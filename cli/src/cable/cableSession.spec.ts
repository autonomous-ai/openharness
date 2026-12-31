// The protocol, driven through a loopback port — no dial, no tmux, no network.
//
// What is worth testing here is not that JSON round-trips. It is the three rules the header names, each of
// which was paid for on real hardware and each of which is invisible until it is wrong:
//
//   · every `hello` is answered, but only an unfamiliar dial gets the whole state pushed again
//   · silence reopens the port, because a dead handle keeps accepting writes
//   · a voice turn with no agent named goes through the router before it goes anywhere
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi, type Mock } from 'vitest'

import { heardClip } from './__fixtures__/heardClip.js'
import { spoken } from './__fixtures__/voiceClips.js'
import { CABLE_MAX_FRAME, CABLE_MAX_PAYLOAD, CableDecoder, CableType, encodeCableFrame } from './cableFrame.js'
import { DaemonCableHost } from './cableHost.js'
import type { MachineFleet } from './machineFleet.js'
import { CableSession, echoesCodeMoves, fitDrawer, SHOWN_ONLY_PREFIX, SWIPE_REST_MS, type CableAgent, type CableHost, type CableMachine, type CablePort, type CableSwarm, type DialAgent, type DialStatus, type ClarifyOutcome, type SendOutcome, type WindowRoute } from './cableSession.js'
import { DeviceLine } from './deviceLine.js'
import { DialLog } from './dialLog.js'
import { noticeSummary } from './dialText.js'
import { dialCommandCard } from './dialCommand.js'
import { quotaLine } from './quotaStop.js'
import type { Transcription } from './voiceSegments.js'
import type { MenuOpt } from './limitMenu.js'
import { questionRowId, type NeedRow } from './needs.js'
import type { ReplyPin } from './notices.js'
import { NO_ACCESS, NO_ACCESS_YET, PortAccessError } from './portAccess.js'
import type { PetStore } from './pets/store.js'
import { DIAL_BRINGS_MS, FRONT_SETTLE_MS } from './hosts/appFilter.js'
import { AppWake } from './hosts/appWake.js'
import { ClaudeAppSource } from './hosts/claudeAppSource.js'
import { CodexAppSource } from './hosts/codexAppSource.js'
import { FRONT_NONE } from './hosts/frontApp.js'
import { observedAgentId, ObservedSource } from './hosts/observed.js'
import { HostRegistry } from './hosts/registry.js'
import type { PtyProcess } from './hosts/scannedApp.js'
import { createTmuxAdapter, createTmuxOuter, OUTER_EVERY_MS } from './hosts/tmux.js'
import type { AppEntry, AppList, AppPick, HostAgent, HostSource, Nest } from './hosts/types.js'
import { deriveLongRecap } from '../lib/deviceRecap.js'
import type { UnreadNotification } from '../lib/notificationRead.js'
import { FULL_TEXT_MAX_BYTES, maskFullText, maskRecapText } from '../lib/recapMask.js'
import type { RegisteredSession } from '../lib/registry.js'
import { ringOn } from '../testing/dialRing.js'
import { jsonTokens } from '../testing/jsonTokens.js'
import { CIRCLE_OTA_KEY } from './fwPush.js'

// The voice router as it runs, watched: what it weighs, and the ranking it asks of the backend, leave this computer.
const router = vi.hoisted(() => ({ routed: [] as unknown[], ranked: [] as unknown[] }))
vi.mock('../lib/voiceRouter.js', async (original) => {
  const actual = await original<typeof import('../lib/voiceRouter.js')>()
  return { ...actual, routeVoiceTask: (...args: Parameters<typeof actual.routeVoiceTask>) => {
    router.routed.push(args)
    return actual.routeVoiceTask(...args)
  } }
})
vi.mock('../lib/routeApi.js', () => ({ rankAgents: async (options: unknown) => {
  router.ranked.push(options)
  return [{ agentId: 'h2', score: 0.9, reason: 'matched' }]
} }))

/** A port whose two ends are both in this process. */
class LoopbackPort implements CablePort {
  readonly path = '/dev/loopback'
  isOpen = true
  /** Everything the daemon wrote, decoded back into messages. */
  readonly sent: Array<Record<string, unknown>> = []
  /** The `seq` of each frame in `sent` (taken off the message, so exact-match specs need not know it); undefined = none. */
  readonly seqs: Array<number | undefined> = []
  /** The raw bytes of every frame written, so a test can assert the 8 KB cap holds. */
  readonly frames: Uint8Array[] = []
  /** Payloads of every pet slice (CableType.Pet) the daemon wrote. */
  readonly petSlices: Buffer[] = []
  closedWith: string | null = null

  private decoder = new CableDecoder()

  constructor(
    private readonly onData: (chunk: Buffer) => void,
    private readonly onClosed: (why: string) => void = () => {},
  ) {}

  async write(bytes: Uint8Array): Promise<void> {
    this.frames.push(bytes)
    this.decoder.feed(Buffer.from(bytes), (frame) => {
      if (frame.type === CableType.Json) {
        const { seq, ...message } = JSON.parse(Buffer.from(frame.payload).toString('utf8')) as Record<string, unknown>
        this.sent.push(message)
        this.seqs.push(seq as number | undefined)
      }
      if (frame.type === CableType.Pet) this.petSlices.push(Buffer.from(frame.payload))
    })
  }

  async close(why = 'closed'): Promise<void> {
    if (!this.isOpen) return
    this.isOpen = false
    this.closedWith = why
    // SerialLink announces its own close; a fake that stays quiet makes "the dial went away" untestable.
    this.onClosed(why)
  }

  /** Speak as the dial. */
  say(msg: Record<string, unknown>): void {
    this.onData(Buffer.from(encodeCableFrame(CableType.Json, Buffer.from(JSON.stringify(msg), 'utf8'))))
  }

  /** Speak as the dial in raw JSON text, for values `JSON.stringify` cannot write, such as `1e999`. */
  sayText(json: string): void {
    this.onData(Buffer.from(encodeCableFrame(CableType.Json, Buffer.from(json, 'utf8'))))
  }

  /** Bytes that are not (all) a frame, as the dial's boot ROM or panic handler writes them. */
  raw(bytes: Buffer): void { this.onData(bytes) }

  pcm(bytes: Buffer): void {
    this.onData(Buffer.from(encodeCableFrame(CableType.Pcm, bytes)))
  }

  /** A framed ESP_LOG line, as the dial sends while the daemon holds its only port. */
  logLine(text: string): void {
    this.onData(Buffer.from(encodeCableFrame(CableType.Log, Buffer.from(text, 'utf8'))))
  }

  /** Only the `t` of each message the daemon sent, in order. */
  types(): string[] {
    return this.sent.map((m) => m.t as string)
  }
}

const LOCAL_ROW: CableMachine = { id: 'mac-local', name: 'MacBook Pro', state: 'ready', local: true }

const AGENTS: CableAgent[] = [
  { id: 'a1', name: 'Fix login screen', engine: 'claude' },
  { id: 'a2', name: 'Device firmware voice', engine: 'codex' },
]

/** The last round firmware that reports a move code made (0.0.59 is the first that does not): the old dial the 750 ms
 *  echo guard is kept for. */
const ECHOING = { fw: '0.0.58' }

/** The Harness Pro's hello as the previous firmware says it, before `needs`: a test of the new one adds `needs: 'v1'`. */
const PRO = {
  board: 'pro', swarms: 'members-v1', recap: 'long-v1', activity: 'steps-v1', stats: 'turn-v1', player: 'library-v1',
  ota: 'v1', appFilter: 'v1', questionTier: 'v1', appCards: 'v1',
}

/** Date moves only when the test moves it. On the real clock a loaded machine let the 750 ms echo window (and the 1 s
 *  switch repaint) close between the command and the report, and a test of that window failed for the machine's speed. */
function stillClock() {
  vi.useFakeTimers({ toFake: ['Date'] })
  onTestFinished(() => { vi.useRealTimers() })
}

/** The host's answer: the words, and whether the backend offers a fallback for an empty one (#5574). */
const transcription = (transcript: string, fallback = false): Transcription => ({ transcript, fallback })

function makeHost(over: Partial<CableHost> = {}) {
  const host: CableHost = {
    localMachine: () => ({ id: 'mac-local', name: 'MacBook Pro' }),
    listMachines: async () => ({ machines: [LOCAL_ROW], source: 'backend' as const }),
    selectedMachine: () => 'mac-local',
    selectMachine: async () => ({ ok: true as const }),
    listSwarms: () => ({ selected: '', swarms: [], tiles: [] }),
    listUnread: () => [],
    selectSwarm: vi.fn(),
    appName: () => 'harness',
    voiceLang: () => 'en',
    listAgents: async () => AGENTS,
    agentTotal: () => AGENTS.length,
    activeSwarm: () => 't1',
    describe: (id) => { const a = AGENTS.find((x) => x.id === id); return a ? { name: a.name, engine: a.engine ?? '', machine: a.machine ?? '' } : undefined },
    sendTurn: vi.fn(),
    stopTurn: vi.fn(() => true),
    scrolled: vi.fn(),
    answer: vi.fn(() => true),
    focus: vi.fn(),
    openAgent: vi.fn(),
    forkAgent: async (id) => ({ ok: true as const, agentId: `${id}-fork` }),
    updateAgent: vi.fn(async () => ({ ok: true as const })),
    listModels: async () => ['runtime-v1:s1:claude:opus@high', 'runtime-v1:s1:claude:sonnet@low'],
    recentSummaries: async () => [],
    transcribe: async () => transcription('fix the login screen'),
    route: async () => ({ agentId: 'a1', confidence: 0.9, reason: 'name matched' }),
    log: () => {},
    ...over,
  }
  return host
}

/** Start a session on a loopback and hand back both ends. Never touches the real serial layer. */
/** A throwaway log directory per session, so no test reads another's lines. */
function tmpLog() { return new DialLog(mkdtempSync(join(tmpdir(), 'cable-'))) }

async function connect(host: CableHost = makeHost(), log = tmpLog()) {
  let port!: LoopbackPort
  const session = new CableSession(host, log, async (onData, onClosed) => {
    port = new LoopbackPort(onData, onClosed)
    return port
  })
  session.start()
  await vi.waitFor(() => expect(port).toBeDefined())
  return { session, port, host }
}

/** Let the microtask queue drain — every send is async. */
const settle = () => new Promise((r) => setTimeout(r, 0))

/** For a push that only the session's own tick sends: it ticks every second, and a change made just after a
 *  tick waits a whole one. vi.waitFor's default second raced that tick, and lost under load (a full unit run
 *  with 12 busy loops, load 93). Several ticks' room. */
const NEXT_TICKS = { timeout: 5_000 }

/** The dial each send names, told later what came of words held for a busy agent outside a pane (#5177). */
const TELL = expect.objectContaining({ device: expect.stringMatching(/^dial-\d+$/), say: expect.any(Function) })

/** A port that takes each write only when told to, and closes over one it has not taken, as the serial link does
 *  (serial.ts: `close` destroys the stream, and what was not written yet goes with it). */
class HeldPort extends LoopbackPort {
  held = false
  /** The writes taken and the close, in order. */
  readonly events: string[] = []
  private readonly waiting: Array<{ take: () => void; drop: () => void }> = []

  override async write(bytes: Uint8Array): Promise<void> {
    if (this.held) await new Promise<void>((resolve, reject) => {
      this.waiting.push({ take: resolve, drop: () => reject(new Error('port closed')) })
    })
    await super.write(bytes)
    this.events.push('written')
  }

  override async close(why?: string): Promise<void> {
    this.events.push('closed')
    for (const { drop } of this.waiting.splice(0)) drop()
    // The serial link's order: each write fails before the close is told.
    await new Promise((resolve) => setImmediate(resolve))
    await super.close(why)
  }

  /** The dial takes the oldest write waiting. */
  take(): void { this.waiting.shift()!.take() }
}

// What the core said of the dial's last words is written as the devices stop (#6058), and the serial link drops a write
// it has not finished when it closes.
describe('cable session stopping', () => {
  /** A session on a HeldPort, open and idle, on a clock the spec moves. */
  const idle = async () => {
    let port: HeldPort | undefined
    const session = new CableSession(makeHost(), tmpLog(), async (onData, onClosed) => (port = new HeldPort(onData, onClosed)))
    session.start()
    await vi.waitFor(() => expect(port).toBeDefined())
    await settle()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    onTestFinished(() => { vi.useRealTimers() })
    port!.events.length = 0
    return { session, port: port! }
  }
  const due = () => new Promise((resolve) => setImmediate(resolve))

  it('stop: a line being written goes out before the port closes', async () => {
    const { session, port } = await idle()
    port.held = true
    // Two at once: the port takes them in order, so the last one's end is both of theirs.
    const lines = [session.toast({ kind: 'answer_here' }), session.toast({ kind: 'fork_gone' })]
    const stopping = session.stop()
    await due()
    expect(port.events).toEqual([])
    port.take()
    await due()
    expect(port.events).toEqual(['written'])
    port.take()
    await Promise.all([stopping, ...lines])
    expect(port.events).toEqual(['written', 'written', 'closed'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stop: a line behind one taken before the stop goes out too', async () => {
    const { session, port } = await idle()
    port.held = true
    const lines = [session.toast({ kind: 'answer_here' }), session.toast({ kind: 'fork_gone' })]
    port.take()
    await lines[0]
    const stopping = session.stop()
    await due()
    expect(port.events).toEqual(['written'])
    port.take()
    await Promise.all([stopping, ...lines])
    expect(port.events).toEqual(['written', 'written', 'closed'])
  })

  it('stop: a port that takes nothing is closed after LAST_WRITE_MS', async () => {
    const { session, port } = await idle()
    port.held = true
    const line = session.toast({ kind: 'answer_here' })
    const stopping = session.stop()
    await vi.advanceTimersByTimeAsync(99)
    expect(port.events).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    await due()
    expect(port.events[0]).toBe('closed')
    await Promise.all([stopping, line])
    expect(port.events).not.toContain('written')
  })

  // As a firmware image's slices do: each is taken in time, and the next is always there.
  it('stop: a port that always has a next write is closed after LAST_WRITE_MS, from the stop and not from each write', async () => {
    const { session, port } = await idle()
    port.held = true
    const sending = (async () => { while (!port.events.includes('closed')) await session.toast({ kind: 'answer_here' }) })()
    const stopping = session.stop()
    for (let taken = 1; taken <= 9; taken++) {
      await vi.advanceTimersByTimeAsync(10)
      port.take()
      await due()
      expect(port.events).toEqual(Array(taken).fill('written'))
    }
    await vi.advanceTimersByTimeAsync(10)
    await due()
    expect(port.events.at(-1)).toBe('closed')
    await Promise.all([stopping, sending])
  }, 5_000)

  it('stop: a write that fails meanwhile ends the wait', async () => {
    const { session, port } = await idle()
    port.held = true
    const line = session.toast({ kind: 'answer_here' })
    const stopping = session.stop()
    await due()
    expect(port.events).toEqual([])
    // Pulled out: the write fails with the port.
    await port.close('unplugged')
    await Promise.all([stopping, line])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stop: closes at once with nothing being written', async () => {
    const { session, port } = await idle()
    await session.toast({ kind: 'answer_here' })
    const stopping = session.stop()
    expect(vi.getTimerCount()).toBe(0)
    expect(port.events).toEqual(['written', 'closed'])
    await stopping
  })
})

describe('cable session', () => {
  const companionSettings = {
    brightness: 40, character: 2, face: 466, muted: true, quiet: false,
    straightTitle: false, focusFace: false, scrollReversed: false, round: true,
    voiceLang: 'en', followCompanion: true, companion: null as string | null,
  }

  it('preserves dial settings and sends no automatic companion presentation', async () => {
    const { session, port } = await connect()
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', proto: 3, settings: companionSettings })
      await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
      await session.focusAgent('a1')
      await settle()
      expect(port.types().filter(type => type.startsWith('companion.'))).toEqual([])
      expect(port.types()).not.toContain('settings.set')
    } finally { await session.stop() }
  })

  it('recovers the selected terminal footer without a transcript start event and bounds captures', async () => {
    const activityText = vi.fn(async () => 'Coalescing...')
    const { session, port } = await connect(makeHost({ activityText }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
      await session.focusAgent('a1')
      port.sent.length = 0
      await session['refreshFocusedActivity']()
      expect(port.sent).toEqual([
        { t: 'turn.started', agentId: 'a1', text: 'Coalescing...' },
        { t: 'turn.activity', agentId: 'a1', text: 'Coalescing...' },
      ])
      await session['refreshFocusedActivity']()
      expect(activityText).toHaveBeenCalledTimes(1)
      // A different selected pane is checked immediately, without forwarding the old word.
      activityText.mockResolvedValueOnce('Working')
      await session.focusAgent('a2')
      await session['refreshFocusedActivity']()
      expect(port.sent.at(-1)).toEqual({ t: 'turn.activity', agentId: 'a2', text: 'Working' })
    } finally { await session.stop() }
  })

  it.each(['done', 'summary', 'error', 'focus', 'disconnect'])(
    'does not recover stale work if %s happens during a footer capture', async end => {
      let finish!: (text: string | null) => void
      const activityText = vi.fn(() => new Promise<string | null>(resolve => { finish = resolve }))
      const { session, port } = await connect(makeHost({ activityText }))
      try {
        port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
        await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
        await session.focusAgent('a1')
        port.sent.length = 0
        const pending = session['refreshFocusedActivity'](); await settle()
        await session['refreshFocusedActivity']()
        expect(activityText).toHaveBeenCalledTimes(1)
        if (end === 'done') await session.turnDone('a1')
        else if (end === 'summary') await session.summary('a1', 'Completed.', 'Completed. All checks passed.')
        else if (end === 'error') await session.turnError('a1', 'Stopped')
        else if (end === 'focus') await session.focusAgent('a2')
        else await session.stop()
        finish('Coalescing...'); await pending
        expect(port.types()).not.toContain('turn.activity')
        expect(port.types()).not.toContain('turn.started')
        if (end === 'done' || end === 'summary' || end === 'error') {
          await session['refreshFocusedActivity']()
          expect(activityText).toHaveBeenCalledTimes(1)
        }
      } finally { await session.stop() }
    })

  it('does not read before connection or invent liveness when no native footer exists', async () => {
    const activityText = vi.fn(async () => null)
    const { session, port } = await connect(makeHost({ activityText }))
    try {
      await session.focusAgent('a1')
      await session['refreshFocusedActivity']()
      expect(activityText).not.toHaveBeenCalled()
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
      port.sent.length = 0
      await session['refreshFocusedActivity']()
      expect(port.sent).toEqual([{ t: 'turn.activity', agentId: 'a1', text: '' }])
    } finally { await session.stop() }
  })

  it('logs the terminal footer by its length, never its words', async () => {
    const lines: string[] = []
    const footer = 'SECRET-FOOTER fix the login bug'
    const activityText = vi.fn(async (): Promise<string | null> => footer)
    const { session, port } = await connect(makeHost({ activityText, log: (line) => lines.push(line) }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
      await session.focusAgent('a1')
      await session['refreshFocusedActivity']()
      expect(lines).toContain(`cable: terminal activity a1: footer ${footer.length} chars`)
      activityText.mockResolvedValueOnce(null)
      await session.focusAgent('a2')
      await session['refreshFocusedActivity']()
      expect(lines).toContain('cable: terminal activity a2: no live footer')
      expect(lines.join('\n')).not.toContain('SECRET')
    } finally { await session.stop() }
  })

  it('sends the exact terminal activity without delaying turn liveness', async () => {
    let finish!: (text: string | null) => void
    const { session, port } = await connect(makeHost({ activityText: () => new Promise(resolve => { finish = resolve }) }))
    try {
      const pending = session.turnStarted('a1', 'Processing'); await settle()
      expect(port.sent).toEqual([{ t: 'turn.started', agentId: 'a1', text: 'Processing' }])
      finish('Coalescing...'); await pending
      expect(port.sent.at(-1)).toEqual({ t: 'turn.activity', agentId: 'a1', text: 'Coalescing...' })
    } finally { await session.stop() }
  })

  it.each(['done', 'summary', 'error', 'disconnect'])(
    'drops a terminal activity read arriving after %s', async end => {
      let finish!: (text: string | null) => void
      const { session, port } = await connect(makeHost({ activityText: () => new Promise(resolve => { finish = resolve }) }))
      try {
        const pending = session.turnStarted('a1', 'Processing'); await settle()
        if (end === 'done') await session.turnDone('a1')
        else if (end === 'summary') await session.summary('a1', 'Done.', 'Done. All checks passed.')
        else if (end === 'error') await session.turnError('a1', 'Stopped')
        else await session.stop()
        finish('Coalescing...'); await pending
        expect(port.sent.some(message => message.t === 'turn.activity')).toBe(false)
      } finally { await session.stop() }
    })

  it('keeps a newer activity read and clears a disappeared footer without inventing a label', async () => {
    const finishes: Array<(text: string | null) => void> = []
    const { session, port } = await connect(makeHost({ activityText: () => new Promise(resolve => finishes.push(resolve)) }))
    try {
      const older = session.turnStarted('a1', 'Processing'); await settle()
      const newer = session.turnStarted('a1', 'Processing'); await settle()
      finishes[1]('Boogieing...'); await newer
      finishes[0]('Coalescing...'); await older
      expect(port.sent.filter(message => message.t === 'turn.activity').map(message => message.text)).toEqual(['Boogieing...'])
      const cleared = session.turnStarted('a1', 'Processing'); await settle()
      finishes[2](null); await cleared
      expect(port.sent.at(-1)).toEqual({ t: 'turn.activity', agentId: 'a1', text: '' })
    } finally { await session.stop() }
  })

  it('extends a live short recap from the supplied body', async () => {
    const { session, port } = await connect()
    try {
      await session.summary('a1', 'Yes.', 'Yes. The fix is installed.')
      expect(port.sent.at(-1)).toMatchObject({ t: 'summary', recap: 'Yes. The fix is installed.', text: 'Yes. The fix is installed.' })
    } finally { await session.stop() }
  })
  it('does not restore an old inbox after a newer empty snapshot', async () => {
    let finish!: (value: Array<{ recap: string; text: string }>) => void
    const history = new Promise<Array<{ recap: string; text: string }>>(resolve => { finish = resolve })
    const { session, port } = await connect(makeHost({ recentSummaries: () => history }))
    try {
      const older = session.replaceNotifications([{ agentId: 'a1', machineId: 'mac-local', question: false, text: '' }])
      await session.replaceNotifications([])
      finish([{ recap: 'Old result.', text: 'Old result.' }]); await older
      expect(port.sent).toEqual([{ t: 'notif.replace', items: [] }])
    } finally { await session.stop() }
  })

  it('keeps a completion seen during a slow restore cleared without losing other questions', async () => {
    let finish!: (value: Array<{ recap: string; text: string }>) => void
    const history = new Promise<Array<{ recap: string; text: string }>>(resolve => { finish = resolve })
    const { session, port } = await connect(makeHost({ recentSummaries: () => history }))
    try {
      const older = session.replaceNotifications([
        { agentId: 'a1', machineId: 'mac-local', question: false, text: '' },
        { agentId: 'a2', machineId: 'mac-local', question: true, text: 'Which branch?' },
      ])
      await session.agentSeen('a1')
      await session.agentSeen('a2')
      finish([{ recap: 'Old result.', text: 'Old result.' }]); await older
      expect(port.sent.at(-1)).toMatchObject({ t: 'notif.replace', items: [
        { agentId: 'a2', question: true, summary: 'Which branch?' },
      ] })
      // A later completion for the same agent is new news, not permanently suppressed.
      await session.replaceNotifications([{ agentId: 'a1', machineId: 'mac-local', question: false, text: 'New result.' }])
      expect(port.sent.at(-1)).toMatchObject({ t: 'notif.replace', items: [
        { agentId: 'a1', question: false, summary: 'New result.' },
      ] })
    } finally { await session.stop() }
  })

  it('carries read tokens through snapshots and accepts only bounded read receipts', async () => {
    const readNotification = vi.fn(), openAgent = vi.fn()
    const { session, port } = await connect(makeHost({ readNotification, openAgent }))
    try {
      await session.replaceNotifications([{ agentId: 'a1', machineId: 'mac-local', question: true, text: 'Which branch?', readToken: 'question-2' }])
      expect(port.sent.at(-1)).toMatchObject({ t: 'notif.replace', items: [{ readToken: 'question-2' }] })
      port.say({ t: 'notif.read', agentId: 'a1', readToken: 'question-2' })
      for (const readToken of ['', 42, null, 'a'.repeat(64), 'line\nbreak']) port.say({ t: 'notif.read', agentId: 'a1', readToken })
      await settle()
      expect(readNotification).toHaveBeenCalledExactlyOnceWith('a1', 'question-2')
      expect(openAgent).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })

  it('bounds every drawer field to what the dial keeps, so eight rows of the worst text stay one frame', async () => {
    const long = '\u0001"\u001f\u007f"'.repeat(200)
    const { session, port } = await connect(makeHost({ describe: () => ({ name: long, engine: 'claude', machine: long }) }))
    try {
      // Every character of an id the dial keeps escaped to two bytes, every summary 1000+ characters of escapes.
      await session.replaceNotifications(Array.from({ length: 8 }, (_, i) => ({
        agentId: '"'.repeat(46) + i, machineId: 'mac-local', question: i % 2 === 0, text: '\u0001"\u007fé\u001f😀'.repeat(300) })))
      const replace = port.sent.find((m) => m.t === 'notif.replace')
      expect(replace).toBeDefined()
      expect(Buffer.byteLength(JSON.stringify(replace), 'utf8')).toBeLessThanOrEqual(CABLE_MAX_PAYLOAD - 256)
      const items = replace!.items as Array<{ name: string; machine: string; summary: string }>
      expect(items).toHaveLength(8)
      for (const { name, machine, summary } of items) {
        for (const [text, max] of [[name, 39], [machine, 39], [summary, 239]] as const) {
          expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(max)
          // Its JSON, quotes aside, no wider than a field of quotes the dial keeps whole.
          expect(Buffer.byteLength(JSON.stringify(text), 'utf8') - 2).toBeLessThanOrEqual(2 * max)
        }
      }
      expect(port.isOpen).toBe(true)
    } finally { await session.stop() }
  })

  it('leaves out a row whose id the dial cannot keep', async () => {
    const { session, port } = await connect()
    try {
      await session.replaceNotifications(['x'.repeat(48), 'é'.repeat(24), 'a\u0001b', 'a\ud800', 'x'.repeat(47), 'a1'].map((agentId) => (
        { agentId, machineId: 'mac-local', question: true, text: 'Which branch?' })))
      expect((port.sent.at(-1)!.items as Array<{ agentId: string }>).map((row) => row.agentId)).toEqual(['x'.repeat(47), 'a1'])
    } finally { await session.stop() }
  })

  it('writes half an emoji in a drawer row as the dial writes a byte it cannot read, so the dial can parse the frame', async () => {
    // JSON escapes a lone surrogate as \ud83d, and the dial's parser refuses the whole frame for it.
    const { session, port } = await connect(makeHost({ describe: () => ({ name: 'Fix \ud83d', engine: 'claude', machine: '\ude00Mac' }) }))
    try {
      await session.replaceNotifications([{ agentId: 'a1', machineId: 'mac-local', question: true, text: 'Ship \ud83d it? 😀' }])
      expect(port.sent.at(-1)!.items).toMatchObject([{ name: 'Fix ?', machine: '?Mac', summary: 'Ship ? it? 😀' }])
    } finally { await session.stop() }
  })

  it('writes half an emoji in any frame as the dial writes a byte it cannot read, so the dial can parse the frame', async () => {
    // JSON escapes a lone surrogate as \ud83d, and the dial's parser refuses the whole frame for it: the agent list and
    // the question never reached the dial.
    const agents = [{ id: 'a1', name: 'Fix \ud83d', engine: 'claude' }]
    const { session, port } = await connect(makeHost({ listAgents: async () => agents, describe: () => ({ name: 'Fix \ud83d', engine: 'claude', machine: '' }) }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
      await session.question('a1', 'q1', [{ key: 'k', q: 'Ship \ud83d it? 😀', options: ['\udc00yes', 'no'] }])
      for (const frame of port.frames) expect(Buffer.from(frame).toString('utf8')).not.toMatch(/\\ud[89a-f]/i)
      expect(port.sent.find((m) => m.t === 'agent')).toMatchObject({ name: 'Fix ?' })
      expect(port.sent.find((m) => m.t === 'question'))
        .toMatchObject({ name: 'Fix ?', questions: [{ q: 'Ship ? it? 😀', options: [] }] })
    } finally { await session.stop() }
  })

  it('keeps words that only read like half an emoji after a backslash', async () => {
    // JSON writes a backslash as \\: the `\ud83d` of a path is words, and half an emoji after a backslash is still half.
    const names = ['C:\\ud83d\\udc00', 'C:\\\\ud83d', 'C:\\\ud83d', 'C:\\\\\ud83d']
    const agents = names.map((name, i) => ({ id: `a${i}`, name, engine: 'claude' }))
    const { session, port } = await connect(makeHost({ listAgents: async () => agents }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
      expect(port.sent.filter((m) => m.t === 'agent').map((m) => m.name))
        .toEqual(['C:\\ud83d\\udc00', 'C:\\\\ud83d', 'C:\\?', 'C:\\\\?'])
    } finally { await session.stop() }
  })

  describe('an answer to a question with half an emoji, which the dial read as ?', () => {
    async function asked(questions: unknown, over: Partial<CableHost> = {}) {
      const c = await connect(makeHost(over))
      c.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(c.port.types()).toContain('agents.end'))
      await c.session.question('a1', 'q1', questions)
      return c
    }

    it('reaches the host in the words it was asked with, and typed words as typed', async () => {
      // '?yes' matched no row of the dialog, which typed it into its free-text row instead of choosing the option.
      const { session, port, host } = await asked([
        { key: 'Ship \ud83d it?', q: 'Ship \ud83d it?', options: ['\ud83dyes', 'no'] },
        { key: 'Why?', q: 'Why?', options: ['tests'] },
      ])
      try {
        port.say({ t: 'answer', agentId: 'a1', requestId: 'q1', answers: { 'Ship ? it?': '?yes', 'Why?': 'see ?' } })
        await vi.waitFor(() => expect(host.answer).toHaveBeenCalled())
        expect(host.answer).toHaveBeenCalledWith('a1', 'q1', { 'Ship \ud83d it?': '\ud83dyes', 'Why?': 'see ?' })
      } finally { await session.stop() }
    })

    it('reaches the host in the words it was asked with when several options are chosen', async () => {
      const { session, port, host } = await asked([{ key: 'k', q: 'Which?', options: ['\ud83da', 'b', 'c'], multi: true }])
      try {
        port.say({ t: 'answer', agentId: 'a1', requestId: 'q1', answers: { k: '?a, b' } })
        await vi.waitFor(() => expect(host.answer).toHaveBeenCalled())
        expect(host.answer).toHaveBeenCalledWith('a1', 'q1', { k: '\ud83da, b' })
      } finally { await session.stop() }
    })

    it.each([
      // An option holding ', ' was cut in two, neither half an option, and its '?' reached the host as the dial read it.
      [['\ud83dYes, continue', 'No', 'Maybe'], '?Yes, continue, Maybe', '\ud83dYes, continue, Maybe'],
      // Read greedily, '?a, b' is an option and '?c' none; only '?a' then 'b, ?c' spells the whole answer.
      [['\ud83da, b', '\ud83da', 'b, \ud83dc'], '?a, b, ?c', '\ud83da, b, \ud83dc'],
    ])('reaches the host in the words it was asked with when a chosen option holds a comma (%j)', async (options, read, words) => {
      const { session, port, host } = await asked([{ key: 'k', q: 'Which?', options, multi: true }])
      try {
        port.say({ t: 'answer', agentId: 'a1', requestId: 'q1', answers: { k: read } })
        await vi.waitFor(() => expect(host.answer).toHaveBeenCalled())
        expect(host.answer).toHaveBeenCalledWith('a1', 'q1', { k: words })
      } finally { await session.stop() }
    })

    it('is refused when two options read the same on the dial', async () => {
      const { session, port, host } = await asked([{ key: 'k', q: 'Which?', options: ['\ud83dyes', '\udc00yes'] }])
      try {
        port.say({ t: 'answer', agentId: 'a1', requestId: 'q1', answers: { k: '?yes' } })
        await vi.waitFor(() => expect(port.types()).toContain('toast'))
        expect(host.answer).not.toHaveBeenCalled()
      } finally { await session.stop() }
    })

    it('reviewed, reaches the host in the words it was asked with', async () => {
      const answerReviewed = vi.fn<NonNullable<CableHost['answerReviewed']>>(async () => ({ ok: true }))
      const { session, port } = await asked([{ key: 'Ship \ud83d it?', q: 'Ship \ud83d it?', options: ['\ud83dyes', 'no'] }],
        { answerReviewed })
      try {
        port.say({ t: 'question.read', agentId: 'a1', requestId: 'read-1' })
        await vi.waitFor(() => expect(port.types()).toContain('question.state'))
        const { token } = port.sent.find((m) => m.t === 'question.state')!
        port.say({ t: 'answer.reviewed', agentId: 'a1', requestId: 'send-1', token, choices: [1] })
        await vi.waitFor(() => expect(port.types()).toContain('answer.receipt'))
        expect(port.sent.find((m) => m.t === 'answer.receipt')).toMatchObject({ ok: true })
        expect(answerReviewed).toHaveBeenCalledWith(expect.objectContaining({
          answers: { 'Ship \ud83d it?': '\ud83dyes' }, selections: { 'Ship \ud83d it?': ['\ud83dyes'] } }))
      } finally { await session.stop() }
    })
    // #6063: a command too long for the dial reads `(in the app)` on its yes rows (cableHost.ts cableQuestionFor).
    describe('a command card too long for the dial', () => {
      const card = [{ key: 'Approve Bash command: x', q: 'Allow: x…', options: ['Yes (in the app)', 'No'], multi: false }]

      it('refuses its yes, picked, and takes its No', async () => {
        const { session, port, host } = await asked(card)
        try {
          port.say({ t: 'answer', agentId: 'a1', requestId: 'q1', answers: { [card[0].key]: 'Yes (in the app)' } })
          await vi.waitFor(() => expect(port.types()).toContain('toast'))
          expect(host.answer).not.toHaveBeenCalled()
          port.say({ t: 'answer', agentId: 'a1', requestId: 'q1', answers: { [card[0].key]: 'No' } })
          await vi.waitFor(() => expect(host.answer).toHaveBeenCalledWith('a1', 'q1', { [card[0].key]: 'No' }))
        } finally { await session.stop() }
      })

      it('reviewed: refuses its yes before anything is sent, and takes its No', async () => {
        const answerReviewed = vi.fn<NonNullable<CableHost['answerReviewed']>>(async () => ({ ok: true }))
        const { session, port } = await asked(card, { answerReviewed })
        try {
          port.say({ t: 'question.read', agentId: 'a1', requestId: 'read-1' })
          await vi.waitFor(() => expect(port.types()).toContain('question.state'))
          const { token } = port.sent.find((m) => m.t === 'question.state')!
          port.say({ t: 'answer.reviewed', agentId: 'a1', requestId: 'send-1', token, choices: [1] })
          await vi.waitFor(() => expect(port.types()).toContain('answer.receipt'))
          expect(port.sent.find((m) => m.t === 'answer.receipt')).toMatchObject({ ok: false })
          expect(answerReviewed).not.toHaveBeenCalled()
          port.say({ t: 'answer.reviewed', agentId: 'a1', requestId: 'send-2', token, choices: [2] })
          await vi.waitFor(() => expect(answerReviewed).toHaveBeenCalledWith(expect.objectContaining({ selections: { [card[0].key]: ['No'] } })))
        } finally { await session.stop() }
      })

      // The drawer row of the same question is in the core's words (the Desktop's line): the ring's are too, or a question
      // read on the dial would come back unread.
      it('rings in the core\'s words, not the dial\'s card', async () => {
        const command = `echo ${'x'.repeat(300)}`, line = `Approve Bash command: ${command}`
        const dial = dialCommandCard('a1', 'q1', [{ key: line, q: line, options: ['Yes', 'No'], multi: false }],
          { dialog: 'Bash command', resolution: 'desktop', command, whole: true })
        const { session, port } = await asked(dial)
        try {
          await vi.waitFor(() => expect(port.types()).toContain('question'))
          expect(port.sent.find((m) => m.t === 'question')!.questions).toEqual([{ key: '', q: noticeSummary(line), options: [] }])
        } finally { await session.stop() }
      })
    })

    // #6066: a round dial that says `questionLong` keeps 1,000 bytes of a question's words and scrolls them, the answers
    // after their end. It reads a command of up to there whole and says yes to it; a dial that does not say it reads the
    // card #6063 cut, whose yes is the app's.
    describe('a command of up to 1,000 bytes', () => {
      const command = `git commit -m '${'é世🙂x'.repeat(88)}'`, line = `Approve Bash command: ${command}`
      const core = [{ key: line, q: line, options: ['Yes', 'No'], multi: false }]
      async function read(hello: Record<string, unknown>) {
        const answerReviewed = vi.fn<NonNullable<CableHost['answerReviewed']>>(async () => ({ ok: true }))
        const c = await connect(makeHost({ answerReviewed }))
        c.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', ...hello })
        await vi.waitFor(() => expect(c.port.types()).toContain('agents.end'))
        await c.session.question('a1', 'q1', dialCommandCard('a1', 'q1', core, { dialog: 'Bash command', resolution: 'desktop', command, whole: true }))
        c.port.say({ t: 'question.read', agentId: 'a1', requestId: 'read-1' })
        await vi.waitFor(() => expect(c.port.types()).toContain('question.state'))
        const state = c.port.sent.find((m) => m.t === 'question.state')!
        return { ...c, answerReviewed, state, asked: (state.questions as Array<{ key: string; q: string; options: string[] }>)[0] }
      }

      it('is read whole by a dial that says questionLong, and its yes is taken', async () => {
        const { session, port, answerReviewed, state, asked } = await read({ questionLong: 'v1' })
        try {
          expect(asked.q).toBe(`Allow: ${command}`)
          expect(asked.options).toEqual(['Yes', 'No'])
          port.say({ t: 'answer.reviewed', agentId: 'a1', requestId: 'send-1', token: state.token, choices: [1] })
          await vi.waitFor(() => expect(answerReviewed).toHaveBeenCalledWith(expect.objectContaining({ selections: { [asked.key]: ['Yes'] } })))
          expect(port.sent.find((m) => m.t === 'answer.receipt')).toMatchObject({ ok: true })
        } finally { await session.stop() }
      })

      it('is cut for a dial that does not say it, and its yes stays the app\'s', async () => {
        const { session, port, answerReviewed, state, asked } = await read({})
        try {
          expect(Buffer.byteLength(asked.q)).toBeLessThanOrEqual(255)
          expect(asked.options).toEqual(['Yes (in the app)', 'No'])
          port.say({ t: 'answer.reviewed', agentId: 'a1', requestId: 'send-1', token: state.token, choices: [1] })
          await vi.waitFor(() => expect(port.types()).toContain('answer.receipt'))
          expect(port.sent.find((m) => m.t === 'answer.receipt')).toMatchObject({ ok: false })
          expect(answerReviewed).not.toHaveBeenCalled()
        } finally { await session.stop() }
      })

      it('rings in the core\'s words on both', async () => {
        for (const hello of [{ questionLong: 'v1' }, {}]) {
          const { session, port } = await read(hello)
          try {
            expect(port.sent.find((m) => m.t === 'question')!.questions).toEqual([{ key: '', q: noticeSummary(line), options: [] }])
          } finally { await session.stop() }
        }
      })
    })
  })

  describe('a pane question holding a key', () => {
    // Fake secrets are joined at run time, so no line of source holds a whole token for a secret scanner to flag.
    const fake = (...parts: string[]) => parts.join('')
    const KEY = fake('sk-', 'F4keKey0'.repeat(4))
    const Q = [{ key: `k ${KEY}`, q: `Use ${KEY}?`, options: [`use ${KEY}`, 'skip'], multi: false }]
    const M = [{ key: 'k [secret]', q: 'Use [secret]?', options: ['use [secret]', 'skip'], multi: false }]
    async function asked(over: Partial<CableHost> = {}) {
      const c = await connect(makeHost(over))
      c.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(c.port.types()).toContain('agents.end'))
      await c.session.question('a1', 'q1', Q)
      await vi.waitFor(() => expect(c.port.types()).toContain('question'))
      return c
    }

    it('is shown masked in its frame, its read and its drawer row, and no frame holds the key', async () => {
      const { session, port } = await asked()
      try {
        expect(port.sent.find((m) => m.t === 'question')).toMatchObject({ agentId: 'a1', questions: [{ q: 'Use [secret]?' }] })
        port.say({ t: 'question.read', agentId: 'a1', requestId: 'read-1' })
        await vi.waitFor(() => expect(port.types()).toContain('question.state'))
        expect(port.sent.find((m) => m.t === 'question.state')).toMatchObject({ questions: M })
        await session.replaceNotifications([])
        expect(port.sent.filter((m) => m.t === 'notif.replace').at(-1)!.items)
          .toContainEqual(expect.objectContaining({ agentId: 'a1', summary: 'Use [secret]?', question: true }))
        expect(JSON.stringify(port.sent)).not.toContain(KEY)
      } finally { await session.stop() }
    })

    it('is given again masked to a dial that lost it', async () => {
      const { session, port } = await asked()
      try {
        port.sent.length = 0
        // Back on another image, the dial greets anew: its RAM, and the question in it, is gone.
        port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.1' })
        await vi.waitFor(() => expect(port.types()).toContain('question'))
        expect(port.sent.find((m) => m.t === 'question')).toMatchObject({ agentId: 'a1', questions: [{ q: 'Use [secret]?' }] })
        expect(JSON.stringify(port.sent)).not.toContain(KEY)
      } finally { await session.stop() }
    })

    it('a reviewed answer picking the option holding the key reaches the host in the original words', async () => {
      const answerReviewed = vi.fn<NonNullable<CableHost['answerReviewed']>>(async () => ({ ok: true }))
      const { session, port } = await asked({ answerReviewed })
      try {
        port.say({ t: 'question.read', agentId: 'a1', requestId: 'read-1' })
        await vi.waitFor(() => expect(port.types()).toContain('question.state'))
        const { token } = port.sent.find((m) => m.t === 'question.state')!
        port.say({ t: 'answer.reviewed', agentId: 'a1', requestId: 'send-1', token, choices: [1] })
        await vi.waitFor(() => expect(port.types()).toContain('answer.receipt'))
        expect(port.sent.find((m) => m.t === 'answer.receipt')).toMatchObject({ ok: true })
        expect(answerReviewed).toHaveBeenCalledWith(expect.objectContaining({
          questions: Q, selections: { [`k ${KEY}`]: [`use ${KEY}`] } }))
      } finally { await session.stop() }
    })
  })

  describe('an answer to a pane question holding a key, which the dial read masked', () => {
    // Fake secrets are joined at run time, so no line of source holds a whole token for a secret scanner to flag.
    const fake = (...parts: string[]) => parts.join('')
    const KEY = fake('sk-', 'F4keKey0'.repeat(4))
    const KEY2 = fake('sk-', 'S3condK3y'.repeat(3))
    const Q = [{ key: `k ${KEY}`, q: `Use ${KEY}?`, options: [`use ${KEY}`, 'skip'], multi: false }]
    async function asked(questions: unknown) {
      const c = await connect(makeHost())
      c.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(c.port.types()).toContain('agents.end'))
      await c.session.question('a1', 'q1', questions)
      return c
    }

    it('reaches the host in the original words', async () => {
      const { session, port, host } = await asked(Q)
      try {
        port.say({ t: 'answer', agentId: 'a1', requestId: 'q1', answers: { 'k [secret]': 'use [secret]' } })
        await vi.waitFor(() => expect(host.answer).toHaveBeenCalled())
        expect(host.answer).toHaveBeenCalledWith('a1', 'q1', { [`k ${KEY}`]: `use ${KEY}` })
      } finally { await session.stop() }
    })

    it('reaches the host in the original words when several options are chosen', async () => {
      const { session, port, host } = await asked([{ key: 'k', q: 'Which?', options: [`a ${KEY}`, 'b', 'c'], multi: true }])
      try {
        port.say({ t: 'answer', agentId: 'a1', requestId: 'q1', answers: { k: 'a [secret], b' } })
        await vi.waitFor(() => expect(host.answer).toHaveBeenCalled())
        expect(host.answer).toHaveBeenCalledWith('a1', 'q1', { k: `a ${KEY}, b` })
      } finally { await session.stop() }
    })

    it.each([
      ['options', [{ key: 'k', q: 'Which?', options: [`use ${KEY}`, `use ${KEY2}`] }], { k: 'use [secret]' }],
      ['questions', [{ key: KEY, q: 'One?', options: ['a', 'b'] }, { key: KEY2, q: 'Two?', options: ['a', 'b'] }],
        { '[secret]': 'a' }],
    ])('is refused when two %s read the same once masked', async (_, questions, answers) => {
      const { session, port, host } = await asked(questions)
      try {
        port.say({ t: 'answer', agentId: 'a1', requestId: 'q1', answers })
        await vi.waitFor(() => expect(port.types()).toContain('toast'))
        expect(host.answer).not.toHaveBeenCalled()
      } finally { await session.stop() }
    })
  })

  it('keeps the leading drawer rows that fit one frame', () => {
    const rows = Array.from({ length: 8 }, (_, i) => ({ agentId: `a${i}`, summary: 'x'.repeat(2000) }))
    const kept = fitDrawer(rows)
    expect(kept).toEqual(rows.slice(0, kept.length))
    expect(kept.length).toBeGreaterThan(0)
    expect(kept.length).toBeLessThan(8)
    expect(Buffer.byteLength(JSON.stringify({ t: 'notif.replace', items: kept }), 'utf8')).toBeLessThanOrEqual(CABLE_MAX_PAYLOAD - 256)
    expect(fitDrawer(rows.slice(0, 2))).toEqual(rows.slice(0, 2))
  })

  it.each(['turn-1', 'turn-2'])('a late read of %s cannot clear a newer snapshot occurrence', async readToken => {
    let finish!: (value: Array<{ recap: string; text: string }>) => void
    const history = new Promise<Array<{ recap: string; text: string }>>(resolve => { finish = resolve })
    const { session, port } = await connect(makeHost({ recentSummaries: () => history }))
    try {
      const pending = session.replaceNotifications([{ agentId: 'a1', machineId: 'mac-local', question: false, text: '', readToken: 'turn-2' }])
      await session.agentSeen('a1', readToken)
      finish([{ recap: 'Same words.', text: 'Same words.' }]); await pending
      const items = port.sent.at(-1)!.items as unknown[]
      expect(items).toHaveLength(readToken === 'turn-2' ? 0 : 1)
    } finally { await session.stop() }
  })

  it('fetches the chosen agent question and submits its reviewed token once', async () => {
    const answerReviewed = vi.fn<NonNullable<CableHost['answerReviewed']>>(async () => ({ ok: true as const }))
    const { session, port } = await connect(makeHost({ answerReviewed }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' }); await settle()
      const questions = [{ key: 'scope', q: 'Which scope?', options: ['File', 'Project'], multi: false }]
      await session.question('a1', 'first', questions)
      await session.question('a2', 'second', questions)
      port.say({ t: 'question.read', agentId: 'a1', requestId: 'read-1' })
      await vi.waitFor(() => expect(port.types()).toContain('question.state'))
      const state = port.sent.find(m => m.t === 'question.state')!
      expect(state).toMatchObject({ ok: true, agentId: 'a1', id: 'first', requestId: 'read-1' })
      const submit = { t: 'answer.reviewed', agentId: 'a1', requestId: 'send-1', token: state.token, choices: [2] }
      port.say(submit); port.say(submit)
      await vi.waitFor(() => expect(port.types().filter(t => t === 'answer.receipt')).toHaveLength(2))
      expect(answerReviewed).toHaveBeenCalledTimes(1)
      expect(answerReviewed.mock.calls[0][0]).toMatchObject({ agentId: 'a1', requestId: 'first', answers: { scope: 'Project' } })
      await session.questionClose('a1', 'first')
      port.say(submit); await settle()
      expect(answerReviewed).toHaveBeenCalledTimes(1)
    } finally { await session.stop() }
  })

  it('carries exact text to another explicit recipient, and consumes it only when sending', async () => {
    const selectPassage = vi.fn<NonNullable<CableHost['selectPassage']>>(async command => command.op === 'pin'
      ? { ok: true, selectionId: 'pick-1', revision: 4, rows: 2, extending: true,
          excerpt: 'source output', text: '  source line\nsecond line' }
      : { ok: false, error: 'Closed' })
    const host = makeHost({ selectPassage, transcribe: vi.fn(async () => transcription('Compare this with your plan.')), route: vi.fn(),
      appFocus: () => ({ machineId: 'mac-local', agentId: 'a1' }) })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' }); await settle()
      port.say({ t: 'carry.prepare', carryId: 'carry-1', requestId: 'carry-request', agentId: 'a1', selectionId: 'pick-1', revision: 3 })
      await vi.waitFor(() => expect(port.types()).toContain('carry.state'))
      expect(port.sent.find(x => x.t === 'carry.state')).toMatchObject({ active: true, carryId: 'carry-1', rows: 2 })
      expect(port.sent.find(x => x.t === 'carry.state')).not.toHaveProperty('text')
      expect(host.sendTurn).not.toHaveBeenCalled()
      port.say({ t: 'voice.begin', uploadId: 'carried', agentId: 'a2', carryId: 'carry-1' })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end' })
      await vi.waitFor(() => expect(host.sendTurn).toHaveBeenCalledOnce())
      const sent = vi.mocked(host.sendTurn).mock.calls[0]!
      expect(sent[0]).toBe('a2')
      expect(sent[1]).toContain('Compare this with your plan.\n\nContext I selected from harness ')
      expect(sent[1]).toContain('>   source line\n> second line')
      expect(host.route).not.toHaveBeenCalled()
      expect(port.sent.find(x => x.t === 'voice.transcript')).toMatchObject({ carryId: 'carry-1', agentId: 'a2' })
      port.say({ t: 'voice.begin', uploadId: 'duplicate', agentId: 'a2', carryId: 'carry-1' })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end' })
      await vi.waitFor(() => expect(port.sent.some(x => x.t === 'voice.error' && x.uploadId === 'duplicate')).toBe(true))
      expect(host.sendTurn).toHaveBeenCalledOnce()
    } finally { await session.stop() }
  })

  it.each([{}, { carryId: null }, { carryId: 'expired', agentId: 'a2' },
    { carryId: 'expired', formId: 'f', formRevision: 1 }, { carryId: 'expired', agentId: 'a2', selectionId: 'pick' }])(
    'invalid carried voice never falls back to bare words or inferred routing: %j', async fields => {
      const host = makeHost({ transcribe: vi.fn(), route: vi.fn(), routeInWindow: vi.fn() })
      const { session, port } = await connect(host)
      try {
        port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' }); await settle()
        port.say({ t: 'voice.begin', uploadId: 'invalid-carry', carryId: 'missing', ...fields })
        for (const frame of heardClip()) port.pcm(frame)
        port.say({ t: 'voice.end' })
        await vi.waitFor(() => expect(port.types()).toContain('voice.error'))
        expect(host.transcribe).not.toHaveBeenCalled()
        expect(host.sendTurn).not.toHaveBeenCalled()
        expect(host.route).not.toHaveBeenCalled()
        expect(host.routeInWindow).not.toHaveBeenCalled()
      } finally { await session.stop() }
    })

  it('dropping carried text during transcription prevents later delivery', async () => {
    let finish!: (s: string) => void
    const host = makeHost({
      selectPassage: async command => command.op === 'pin'
        ? { ok: true, selectionId: 'p', revision: 2, rows: 1, extending: false, excerpt: 'source', text: 'source' }
        : { ok: false, error: 'Closed' },
      transcribe: vi.fn(() => new Promise<Transcription>(resolve => { finish = (text) => resolve(transcription(text)) })),
    })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' }); await settle()
      port.say({ t: 'carry.prepare', carryId: 'carry-drop', requestId: 'r', agentId: 'a1', selectionId: 'p', revision: 1 })
      await vi.waitFor(() => expect(port.types()).toContain('carry.state'))
      port.say({ t: 'voice.begin', uploadId: 'drop', agentId: 'a2', carryId: 'carry-drop' })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end' })
      await vi.waitFor(() => expect(host.transcribe).toHaveBeenCalledOnce())
      port.say({ t: 'carry.cancel', carryId: 'carry-drop' }); await settle()
      finish('Explain this'); await settle()
      expect(host.sendTurn).not.toHaveBeenCalled()
      expect(port.types()).not.toContain('voice.transcript')
    } finally { await session.stop() }
  })

  it('a refused recipient keeps the passage for an explicit retry', async () => {
    const host = makeHost({
      selectPassage: async command => command.op === 'pin'
        ? { ok: true, selectionId: 'p', revision: 2, rows: 1, extending: false, excerpt: 'source', text: 'source' }
        : { ok: false, error: 'Closed' },
      sendTurn: vi.fn().mockReturnValueOnce({ ok: false, reason: 'offline' }).mockReturnValue({ ok: true }),
    })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' }); await settle()
      port.say({ t: 'carry.prepare', carryId: 'carry-retry', requestId: 'r', agentId: 'a1', selectionId: 'p', revision: 1 })
      await vi.waitFor(() => expect(port.types()).toContain('carry.state'))
      port.say({ t: 'voice.begin', uploadId: 'refused', agentId: 'a2', carryId: 'carry-retry' })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end' })
      await vi.waitFor(() => expect(port.types()).toContain('voice.error'))
      expect(port.types()).not.toContain('voice.transcript')
      expect(host.sendTurn).toHaveBeenCalledOnce()
      port.say({ t: 'voice.begin', uploadId: 'retry', agentId: 'a2', carryId: 'carry-retry' })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end' })
      await vi.waitFor(() => expect(port.types()).toContain('voice.transcript'))
      expect(host.sendTurn).toHaveBeenCalledTimes(2)
      expect(vi.mocked(host.sendTurn).mock.calls[1]![1]).toContain('> source')
    } finally { await session.stop() }
  })

  it('a dial that says appFilter on an app\'s ring with a window open carries text to an agent of that ring', async () => {
    const ring: CableAgent[] = [{ id: 'o1', name: 'scratch', engine: 'claude' }]
    const host = makeHost({
      selectPassage: async command => command.op === 'pin'
        ? { ok: true, selectionId: 'p', revision: 2, rows: 1, extending: false, excerpt: 'source', text: 'source' }
        : { ok: false, error: 'Closed' },
      // The window's tab holds a1 and a2; the dial, on an app's ring, holds o1.
      listAgentSnapshot: async (opts) => opts?.apps
        ? { agents: ring, tab: '', total: ring.length, view: 'machine' as const }
        : { agents: AGENTS, tab: 't1', total: AGENTS.length },
      activeSwarm: (opts) => opts?.apps ? '' : 't1',
      sendTurn: vi.fn(() => ({ ok: true as const })),
    })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', appFilter: 'v1' }); await settle()
      port.say({ t: 'carry.prepare', carryId: 'carry-ring', requestId: 'r', agentId: 'a1', selectionId: 'p', revision: 1 })
      await vi.waitFor(() => expect(port.types()).toContain('carry.state'))
      port.say({ t: 'voice.begin', uploadId: 'ring', agentId: 'o1', carryId: 'carry-ring' })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end' })
      await vi.waitFor(() => expect(port.types()).toContain('voice.transcript'))
      expect(vi.mocked(host.sendTurn).mock.calls[0]![0]).toBe('o1')
      expect(port.types()).not.toContain('voice.error')
    } finally { await session.stop() }
  })

  it('routes form choices without terminal input and acknowledges the exact device request', async () => {
    const form = vi.fn<NonNullable<CableHost['form']>>(async () => ({
      ok: true, active: true, revision: 2, label: 'Codex', position: 1, total: 3, busy: false, enabled: true }))
    const host = makeHost({ form }), { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' }); await settle()
      port.say({ t: 'form', op: 'move', formId: 'form-one', requestId: 'form-2', revision: 1, delta: 1 })
      await vi.waitFor(() => expect(port.sent.some(x => x.t === 'form.state')).toBe(true))
      expect(form).toHaveBeenCalledExactlyOnceWith({ op: 'move', formId: 'form-one', revision: 1, delta: 1 })
      expect(port.sent.find(x => x.t === 'form.state')).toMatchObject({ requestId: 'form-2', formId: 'form-one', label: 'Codex' })
      expect(host.openAgent).not.toHaveBeenCalled()
      expect(host.sendTurn).not.toHaveBeenCalled()
      expect(host.answer).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })

  it('visits and returns with correlated acknowledgements and no terminal actions', async () => {
    const visit = vi.fn<NonNullable<CableHost['visit']>>(async command => ({
      ok: true, active: command.op === 'open', agentId: command.op === 'open' ? 'a2' : 'a1', label: 'My work' }))
    const host = makeHost({ visit })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' }); await settle()
      port.say({ t: 'visit', op: 'open', visitId: 'visit-one', requestId: 'open-one', agentId: 'a2' })
      await vi.waitFor(() => expect(port.sent.some(x => x.t === 'visit.state')).toBe(true))
      expect(port.sent.find(x => x.t === 'visit.state')).toMatchObject({ requestId: 'open-one', visitId: 'visit-one', active: true, agentId: 'a2' })
      port.say({ t: 'visit', op: 'back', visitId: 'visit-one', requestId: 'back-one' }); await settle()
      expect(port.sent.find(x => x.requestId === 'back-one')).toMatchObject({ active: false, agentId: 'a1' })
      expect(host.openAgent).not.toHaveBeenCalled()
      expect(host.sendTurn).not.toHaveBeenCalled()
      expect(host.answer).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })

  it('latest-output requests use the visit receipt and never become agent input', async () => {
    const visit = vi.fn<NonNullable<CableHost['visit']>>(async () => ({
      ok: true, active: true, agentId: 'a1', label: 'Your reading' }))
    const host = makeHost({ visit })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' }); await settle()
      port.say({ t: 'visit', op: 'latest', visitId: 'visit-reading', requestId: 'reading-1', agentId: 'a1' })
      await vi.waitFor(() => expect(port.sent.some(x => x.t === 'visit.state')).toBe(true))
      expect(visit).toHaveBeenCalledExactlyOnceWith({ op: 'latest', visitId: 'visit-reading', agentId: 'a1' })
      expect(port.sent.find(x => x.t === 'visit.state')).toMatchObject({
        requestId: 'reading-1', visitId: 'visit-reading', active: true, agentId: 'a1' })
      expect(host.openAgent).not.toHaveBeenCalled()
      expect(host.sendTurn).not.toHaveBeenCalled()
      expect(host.answer).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })

  it('pins selected terminal text at voice start and sends it with the spoken instruction', async () => {
    const selectPassage = vi.fn<CableHost['selectPassage'] & {}>(async command => command.op === 'pin'
      ? { ok: true, selectionId: 'selection-1', revision: 4, rows: 2, extending: true,
          excerpt: 'quoted output', text: '  first line\nsecond line' }
      : { ok: false, error: 'Selection closed.' })
    const host = makeHost({ selectPassage, transcribe: vi.fn(async () => transcription('Explain this.')),
      appFocus: () => ({ machineId: 'mac-local', agentId: 'a1' }) })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await settle()
      port.say({ t: 'voice.begin', uploadId: 'quoted', agentId: 'a2', selectionId: 'selection-1', selectionRevision: 3 })
      await settle()
      expect(selectPassage).toHaveBeenCalledWith({ op: 'pin', agentId: 'a2', selectionId: 'selection-1', revision: 3 })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end' })
      await vi.waitFor(() => expect(host.sendTurn).toHaveBeenCalledOnce())
      expect(host.sendTurn).toHaveBeenCalledWith('a2', 'Explain this.\n\nContext I selected from this agent\'s terminal:\n>   first line\n> second line', undefined, TELL)
      expect(port.sent.find(x => x.t === 'voice.transcript')).toMatchObject({ text: 'Explain this.', uploadId: 'quoted' })
    } finally { await session.stop() }
  })

  it('refuses quoted voice when the selected text changed, without submitting bare words', async () => {
    const host = makeHost({ selectPassage: vi.fn(async () => ({ ok: false as const, error: 'That text changed. Choose it again.' })),
      transcribe: vi.fn(async () => transcription('explain this')) })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await settle()
      port.say({ t: 'voice.begin', uploadId: 'changed', agentId: 'a2', selectionId: 'old', selectionRevision: 1 })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end' })
      await vi.waitFor(() => expect(port.types()).toContain('voice.error'))
      expect(host.sendTurn).not.toHaveBeenCalled()
      expect(host.transcribe).not.toHaveBeenCalled()
      expect(port.sent.find(x => x.t === 'voice.error')).toMatchObject({ uploadId: 'changed', message: 'That text changed. Choose it again.' })
    } finally { await session.stop() }
  })

  it('discard during a pending text pin cannot send or revive the recording', async () => {
    let pin!: (result: import('./windowSelection.js').SelectionResult) => void
    const host = makeHost({ selectPassage: command => command.op === 'pin'
      ? new Promise(resolve => { pin = resolve }) : Promise.resolve({ ok: false, error: 'Closed' }),
      transcribe: vi.fn(async () => transcription('explain')) })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await settle()
      port.say({ t: 'voice.begin', uploadId: 'cancelled-quote', agentId: 'a1', selectionId: 'selected', selectionRevision: 1 })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end' })
      await settle()
      port.say({ t: 'voice.abort', uploadId: 'cancelled-quote' })
      pin({ ok: true, selectionId: 'selected', revision: 2, rows: 1, excerpt: 'a', extending: false, text: 'a' })
      await settle()
      expect(host.sendTurn).not.toHaveBeenCalled()
      expect(host.transcribe).not.toHaveBeenCalled()
      expect(port.types()).not.toContain('voice.transcript')
    } finally { await session.stop() }
  })

  it('answers hello with welcome and pushes the agent list once', async () => {
    const { session, port } = await connect()
    port.say({ t: 'hello', product: 'harness', fw: '0.1.0', proto: 1, mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))

    expect(port.types()).toEqual(
      // Machines FIRST: the dial paints its machine name from this list, so an agent list that lands
      // ahead of it shows a nameless placeholder for a frame. Tabs next, for the same reason: the line
      // naming the tab is drawn on the tile the agent list is about to build.
      //
      // `notif.replace` LAST, and that order is the point too: it names agents, and a drawer row for one
      // the carousel does not hold yet has nothing to draw itself against. A dial that has just greeted
      // us is the one moment its drawer is known to be empty — its rows live in RAM.
      ['welcome', 'machines.begin', 'machine', 'machines.end', 'swarms', 'agents.begin', 'agent', 'agent', 'agents.end', 'notif.replace'],
    )
    const welcome = port.sent[0]
    expect(welcome).toMatchObject({ t: 'welcome', app: 'harness', machine: { name: 'MacBook Pro' } })
    // Streamed one per message: a hundred agents do not fit in one 8 KB frame, and the dial must not have
    // to reassemble anything.
    expect(port.sent.find((m) => m.t === 'agent')).toMatchObject({ t: 'agent', id: 'a1', name: 'Fix login screen', engine: 'claude' })
    await session.stop()
  })

  it('advertises only the optional device controls this host implements', async () => {
    const core = await connect()
    core.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(core.port.types()).toContain('welcome'))
    expect(core.port.sent[0].features).toEqual(['voice.draft', 'agents.refresh', 'settings'])
    await core.session.stop()

    const advanced = await connect(makeHost({
      form: async () => ({ ok: false, active: false, error: 'test' }),
      visit: async () => ({ ok: false, active: false, error: 'test' }),
      selectPassage: async () => ({ ok: false, error: 'test' }),
      answerReviewed: async () => ({ ok: false, error: 'test' }),
    }))
    advanced.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(advanced.port.types()).toContain('welcome'))
    expect(advanced.port.sent[0].features).toEqual(['voice.draft', 'agents.refresh', 'form', 'selection', 'visit', 'question.review', 'settings'])
    await advanced.session.stop()
  })

  it('carries the device settings both ways, and lets a refusal correct the window', async () => {
    /*
     * The device owns these. This computer proposes, and what comes back is what the device HOLDS —
     * read back from its own NVS, not echoed from the request. That is what makes a refusal
     * self-correcting: a window that asked for a character this image does not have is told the real
     * one rather than left showing its own optimism.
     */
    const seen: unknown[] = []
    const lines: string[] = []
    const { session, port } = await connect(makeHost({ onDialStatus: (s) => seen.push(s), log: (l) => lines.push(l) }))
    const settings = {
      brightness: 80, character: 0, face: 466, muted: false, quiet: false, straightTitle: false,
      focusFace: false, scrollReversed: false, round: true, voiceLang: 'vi',
    }
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.0.90', proto: 3, settings })
    await vi.waitFor(() => expect(seen.at(-1)).toMatchObject({ attached: true, settings }))

    // Only the named field crosses. Two windows open on one device must not overwrite each other with
    // whatever each of them last saw.
    await session.setSettings({ character: 9 })
    expect(port.sent.at(-1)).toEqual({ t: 'settings.set', character: 9 })
    await session.setSettings({})
    expect(port.sent.at(-1)).toEqual({ t: 'settings.set', character: 9 })   // nothing to say, nothing sent

    port.say({ t: 'settings.state', ok: false, error: 'This device has no such character.', settings })
    await vi.waitFor(() => expect(seen.at(-1)).toMatchObject({ settings }))
    // The dial's own words stay out of the log: a refusal is said by its length.
    expect(lines).toContain('cable: device refused a settings change: text(34)')

    // A change made on the glass arrives unprompted and moves the pane.
    const quieter = { ...settings, quiet: true, brightness: 20 }
    port.say({ t: 'settings.state', ok: true, settings: quieter })
    await vi.waitFor(() => expect(seen.at(-1)).toMatchObject({ settings: quieter }))

    // Half an object is refused whole: a default here is a value this computer invented, and the pane
    // would then show a setting the device does not have.
    port.say({ t: 'settings.state', ok: true, settings: { brightness: 50 } })
    await settle()
    expect(seen.at(-1)).toMatchObject({ settings: quieter })
    await session.stop()
  })

  it('drops a screenTurned from an older Pro firmware and still parses the settings', async () => {
    const seen: any[] = []
    const { session, port } = await connect(makeHost({ onDialStatus: (s) => seen.push(s) }))
    const base = {
      brightness: 80, character: 0, face: 720, muted: false, quiet: false, straightTitle: false,
      focusFace: false, scrollReversed: false, round: false, voiceLang: 'en',
    }
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', board: 'pro', proto: 3, settings: { ...base, screenTurned: true } })
    await vi.waitFor(() => expect(seen.at(-1)?.settings?.brightness).toBe(80))
    expect(seen.at(-1).settings).not.toHaveProperty('screenTurned')
    await session.stop()
  })

  it('carries the optional uiSkin of a Pro, drops only an unknown skin, and sends it', async () => {
    const seen: any[] = []
    const { session, port } = await connect(makeHost({ onDialStatus: (s) => seen.push(s) }))
    const base = {
      brightness: 80, character: 0, face: 720, muted: false, quiet: false, straightTitle: false,
      focusFace: false, scrollReversed: false, round: false, voiceLang: 'en',
    }
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', board: 'pro', proto: 3, settings: { ...base, uiSkin: 'console' } })
    await vi.waitFor(() => expect(seen.at(-1)?.settings?.uiSkin).toBe('console'))
    port.say({ t: 'settings.state', ok: true, settings: { ...base, brightness: 10, uiSkin: 'neon' } })
    await settle()
    await vi.waitFor(() => expect(seen.at(-1).settings.brightness).toBe(10))
    expect(seen.at(-1).settings.uiSkin).toBeUndefined()
    await session.setSettings({ uiSkin: 'console' })
    expect(port.sent.at(-1)).toEqual({ t: 'settings.set', uiSkin: 'console' })
    await session.stop()
  })

  it('refuses a uiSkin patch when the device never reported a uiSkin', async () => {
    const { session, port } = await connect(makeHost({}))
    const base = {
      brightness: 80, character: 0, face: 720, muted: false, quiet: false, straightTitle: false,
      focusFace: false, scrollReversed: false, round: false, voiceLang: 'en',
    }
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', board: 'pro', proto: 3, settings: base })
    await settle()
    const before = port.sent.length
    expect(await session.setSettings({ uiSkin: 'console' })).toBe(false)
    expect(port.sent.length).toBe(before)
    expect(await session.setSettings({ brightness: 10 })).toBe(true)
    await session.stop()
  })

  it("readSettings drops an old Pro's screen", async () => {
    const seen: any[] = []
    const { session, port } = await connect(makeHost({ onDialStatus: (s) => seen.push(s) }))
    const base = {
      brightness: 80, character: 0, face: 720, muted: false, quiet: false, straightTitle: false,
      focusFace: false, scrollReversed: false, round: false, voiceLang: 'en',
    }
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', board: 'pro', proto: 3, settings: { ...base, screen: 'inbox' } })
    await vi.waitFor(() => expect(seen.at(-1)?.settings?.brightness).toBe(80))
    expect(seen.at(-1).settings).not.toHaveProperty('screen')
    port.say({ t: 'settings.state', ok: true, settings: { ...base, brightness: 20, screen: 'pets' } })
    await vi.waitFor(() => expect(seen.at(-1).settings.brightness).toBe(20))
    expect(seen.at(-1).settings).not.toHaveProperty('screen')
    await session.stop()
  })

  it('answers a repeat hello WITHOUT re-pushing the list', async () => {
    const { session, port } = await connect()
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    port.sent.length = 0

    // The dial greets every 15 s for as long as it is plugged in. Re-attaching on each of those re-sends
    // the whole state four times a minute and undoes the "say nothing when nothing changed" rule.
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()
    expect(port.types()).toEqual(['welcome'])
    await session.stop()
  })

  it('tells the host the dial is there, on which firmware, and when it leaves — never on a keepalive', async () => {
    // What a window draws in its rail. Attach and detach are the two facts; a repeat greeting is
    // neither, and a rail that redraws four times a minute to say "still here" is noise.
    const seen: unknown[] = []
    const { session, port } = await connect(makeHost({ onDialStatus: (status) => seen.push(status) }))
    port.say({ t: 'hello', product: 'harness', fw: '0.0.58', proto: 1, mac: 'aa:bb' })
    await vi.waitFor(() => expect(seen).toEqual([{ attached: true, fw: '0.0.58', mac: 'aa:bb' }]))

    port.say({ t: 'hello', product: 'harness', fw: '0.0.58', proto: 1, mac: 'aa:bb' })
    await settle()
    expect(seen).toHaveLength(1)

    // Unplugged still says WHICH device left. A desk can hold two, and the settings pane has to know
    // whose rows to show read-only rather than dropping a robot off the list.
    await port.close('unplugged')
    await vi.waitFor(() => expect(seen.at(-1)).toEqual({ attached: false, mac: 'aa:bb' }))
    await session.stop()
  })

  it('re-attaches for a DIFFERENT dial', async () => {
    const { session, port } = await connect()
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    port.sent.length = 0

    port.say({ t: 'hello', product: 'harness', mac: 'cc:dd' })
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    expect(port.types()).toEqual(
      // Machines FIRST: the dial paints its machine name from this list, so an agent list that lands
      // ahead of it shows a nameless placeholder for a frame. Tabs next, for the same reason: the line
      // naming the tab is drawn on the tile the agent list is about to build.
      //
      // `notif.replace` LAST, and that order is the point too: it names agents, and a drawer row for one
      // the carousel does not hold yet has nothing to draw itself against. A dial that has just greeted
      // us is the one moment its drawer is known to be empty — its rows live in RAM.
      ['welcome', 'machines.begin', 'machine', 'machines.end', 'swarms', 'agents.begin', 'agent', 'agent', 'agents.end', 'notif.replace'],
    )
    await session.stop()
  })

  it('names the swarms once and again only when they change, and relays a pick', async () => {
    let swarms = { selected: 's1', swarms: [{ id: 's1', name: 'Workshop', agents: 2, panes: 2 }, { id: 's2', name: 'Launch', agents: 0, panes: 0 }], tiles: [] }
    const host = makeHost({ listSwarms: () => swarms })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    expect(port.sent.filter((m) => m.t === 'swarms')).toEqual([
      { t: 'swarms', selected: 's1', items: [{ id: 's1', name: 'Workshop', agents: 2, panes: 2 }, { id: 's2', name: 'Launch', agents: 0, panes: 0 }], tiles: [] },
    ])

    // Ticks with nothing new say nothing new — the same rule as the wheel.
    await settle()
    expect(port.sent.filter((m) => m.t === 'swarms')).toHaveLength(1)

    // The dial picks. The host is told and nothing is answered on the wire: the window's new desk is
    // the answer, and it arrives as the next swarms/ring push.
    port.say({ t: 'swarm.select', swarmId: 's2' })
    await settle()
    expect(host.selectSwarm).toHaveBeenCalledWith('s2')
    swarms = { ...swarms, selected: 's2' }
    await vi.waitFor(() => expect(port.sent.filter((m) => m.t === 'swarms')).toHaveLength(2), NEXT_TICKS)
    expect(port.sent.filter((m) => m.t === 'swarms')[1]).toMatchObject({ selected: 's2' })
    await session.stop()
  })

  it('pushes again when a tab gains a tile but no agent', async () => {
    // The change this field exists for: a terminal opened on a tab that holds no agent moves the
    // TILE count and nothing else. A diff watching only `agents` swallowed that push and left the
    // dial showing a row it still believed was empty — the row it would then refuse to list.
    let swarms = { selected: 's1', swarms: [{ id: 's1', name: 'Shell', agents: 0, panes: 0 }], tiles: [] }
    const host = makeHost({ listSwarms: () => swarms })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.sent.filter((m) => m.t === 'swarms')).toHaveLength(1))

    swarms = { selected: 's1', swarms: [{ id: 's1', name: 'Shell', agents: 0, panes: 1 }], tiles: [] }
    await vi.waitFor(() => expect(port.sent.filter((m) => m.t === 'swarms')).toHaveLength(2), NEXT_TICKS)
    expect(port.sent.filter((m) => m.t === 'swarms')[1]).toMatchObject({
      items: [{ id: 's1', agents: 0, panes: 1 }],
    })
    await session.stop()
  })

  it('delivers a turn through the host, not through the protocol', async () => {
    const host = makeHost()
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()
    port.say({ t: 'turn.send', agentId: 'a2', text: 'flash it' })
    await settle()
    expect(host.sendTurn).toHaveBeenCalledWith('a2', 'flash it', undefined, TELL)
    await session.stop()
  })

  // Words held for a busy agent outside a pane (#5177): the host tells this dial later, by its toast, and each dial is a
  // device of its own for its share of them.
  it('names itself to a turn it sends, and is told later by its toast', async () => {
    const host = makeHost()
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()
    port.say({ t: 'turn.send', agentId: 'a2', text: 'flash it' })
    await settle()
    const tell = vi.mocked(host.sendTurn).mock.calls[0][3]!
    const other = await connect(makeHost())
    expect(tell.device).not.toBe((other.session as unknown as { tell: { device: string } }).tell.device)
    port.sent.length = 0
    tell.say({ kind: 'sent', name: 'api' })
    await settle()
    expect(port.sent).toEqual([expect.objectContaining({ t: 'toast', text: 'Sent to api.' })])
    await other.session.stop()
    await session.stop()
  })

  // Told later, by no one awaited: a toast whose write and close both fail is no unhandled rejection, which ends the
  // devices process (lib/log.ts exitOnFatal).
  it('a toast told later that fails is no unhandled rejection', async () => {
    const host = makeHost()
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()
    port.say({ t: 'turn.send', agentId: 'a2', text: 'flash it' })
    await settle()
    const tell = vi.mocked(host.sendTurn).mock.calls[0][3]!
    port.write = async () => { throw new Error('the port') }
    port.close = async () => { throw new Error('the close') }
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      tell.say({ kind: 'sent', name: 'api' })
      await settle()
      await settle()
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
      port.close = async () => {}
      await session.stop()
    }
  })

  it('says so when the port is another product\'s, or never speaks at all, and never of a real dial', async () => {
    // Told to whoever owns discovery, so a second ESP32 on the desk stops being opened every minute.
    // A port that has been a dial is never reported: a hung or rebooting dial goes quiet and comes back.
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    try {
      const reports: Array<[string, string]> = []
      const host = makeHost({ onForeignPort: (path, why) => { reports.push([path, why]) } })

      // 1. Another product's greeting.
      const other = await connect(host)
      other.port.say({ t: 'hello', product: 'grid', fw: '0.1.2', proto: 1, mac: 'aa:bb' })
      await settle()
      expect(reports).toEqual([['/dev/loopback', "greeted as 'grid'"]])
      await other.session.stop()

      // 2. A port that never says anything.
      reports.length = 0
      const quiet = await connect(host)
      await settle()
      for (let sec = 0; sec < 25; sec++) { vi.advanceTimersByTime(1_000); await settle() }
      expect(reports).toEqual([['/dev/loopback', 'silent']])
      await quiet.session.stop()

      // 3. A real dial that then goes quiet is not written off.
      reports.length = 0
      const dial = await connect(host)
      dial.port.say({ t: 'hello', product: 'harness', fw: '0.1.0', proto: 1, mac: 'aa:bb' })
      await settle()
      for (let sec = 0; sec < 25; sec++) { vi.advanceTimersByTime(1_000); await settle() }
      expect(reports).toEqual([])
      await dial.session.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it("refuses a dial that names another product, and lets go of its port", async () => {
    // The framing magic should already have made this greeting unreadable — reaching here means something
    // this code cannot see has changed (a re-unified magic, a fork of the firmware, a third product). The
    // safe reading of "I do not recognise you" is never "you are probably mine".
    const host = makeHost()
    const { session, port } = await connect(host)

    port.say({ t: 'hello', product: 'grid', fw: '0.1.2', proto: 1, mac: 'aa:bb' })
    await settle()

    // No welcome: a welcome is what starts a session, and there is no session to have with someone
    // else's dial. And the port is released, because two daemons reading one tty take turns stealing
    // each other's bytes — a stalemate that breaks BOTH links, not just this one.
    expect(port.types()).not.toContain('welcome')
    expect(port.closedWith).toBe('another product')
    await session.stop()
  })

  it('refuses a greeting that names no product at all', async () => {
    // Absence has to mean no. Reading it as "probably ours" puts the hole straight back: the firmware
    // that predates this field is exactly the firmware the sibling product can still capture.
    const host = makeHost()
    const { session, port } = await connect(host)

    port.say({ t: 'hello', fw: '0.0.39', proto: 2, mac: 'aa:bb' })
    await settle()

    expect(port.types()).not.toContain('welcome')
    await session.stop()
  })

  it('writes a given image to a given dial once, however many sessions it takes', async () => {
    // `offered` is per SESSION and every flash ends in a reboot that starts a new one, so it cannot see a
    // loop. Two daemons disagreeing about who owns a board flash it every fifteen seconds — 3 MB a time,
    // ~700 MB an hour — and the dial pays in erase cycles. This is the memory that outlives the port.
    const image = Buffer.alloc(2048, 9)
    const host = makeHost({
      firmwareFor: async () => ({ version: '9.9.9', image, sha256: 'x'.repeat(64) }),
    })
    const { session, port } = await connect(host)

    port.say({ t: 'hello', product: 'harness', fw: '0.0.1', proto: 2, mac: 'aa:bb' })
    await settle()
    expect(port.types().filter((t) => t === 'fw.offer')).toHaveLength(1)

    // A new session for the same dial — what a reboot looks like from here.
    port.sent.length = 0
    port.say({ t: 'hello', product: 'harness', fw: '0.0.1', proto: 2, mac: 'aa:bb' })
    await settle()
    expect(port.types()).not.toContain('fw.offer')
    await session.stop()
  })

  describe('firmware retries', () => {
    const image = Buffer.alloc(2048, 9)
    const hi = { t: 'hello', product: 'harness', fw: '0.0.1', proto: 2, mac: 'aa:bb' }
    const host = () => makeHost({ firmwareFor: async () => ({ version: '9.9.9', image, sha256: 'x'.repeat(64) }) })
    const offers = (port: LoopbackPort) => port.types().filter((t) => t === 'fw.offer').length

    it('a declined offer is offered again at the next hello', async () => {
      const { session, port } = await connect(host())
      port.say(hi)
      await settle()
      port.say({ t: 'fw.error', message: 'busy' })
      await settle()
      port.say(hi)
      await settle()
      expect(offers(port)).toBe(2)
      await session.stop()
    })

    it('a dial\'s refusal of an image, or of a settings change, is logged by its code or length', async () => {
      const lines: string[] = []
      const { session, port } = await connect(makeHost({
        firmwareFor: async () => ({ version: '9.9.9', image, sha256: 'x'.repeat(64) }), log: (line) => lines.push(line),
      }))
      for (const refusal of [{ message: 'no room at /Users/sentinel/fw' }, { message: 'BUSY' }, {}]) {
        port.say(hi)
        await settle()
        port.say({ t: 'fw.error', ...refusal })
        await settle()
      }
      for (const refusal of [{ error: 'no such face in /Users/sentinel' }, { error: 'UNKNOWN_SKIN' }, {}]) {
        port.say({ t: 'settings.state', ok: false, ...refusal })
        await settle()
      }
      expect(lines).toEqual(expect.arrayContaining([
        'cable: firmware 9.9.9 refused: text(29) (0/2048 B)',
        'cable: firmware 9.9.9 refused: BUSY (0/2048 B)',
        'cable: firmware 9.9.9 refused: no reason given (0/2048 B)',
        'cable: device refused a settings change: text(31)',
        'cable: device refused a settings change: UNKNOWN_SKIN',
        'cable: device refused a settings change: no reason given',
      ]))
      expect(lines.join('\n')).not.toContain('sentinel')
      await session.stop()
    })

    it('holds off after 3 attempts in an hour', async () => {
      const { session, port } = await connect(host())
      for (let i = 0; i < 4; i++) {
        port.say(hi)
        await settle()
        port.say({ t: 'fw.error', message: 'busy' })
        await settle()
      }
      expect(offers(port)).toBe(3)
      await session.stop()
    })

    it('never re-offers after fw.done, even if the dial greets with the old version again', async () => {
      const { session, port } = await connect(host())
      port.say(hi)
      await settle()
      port.say({ t: 'fw.done' })
      await settle()
      port.say(hi)
      await settle()
      expect(offers(port)).toBe(1)
      await session.stop()
    })

    it('a transfer whose acked bytes stop advancing for 30 s is over, and is offered again', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const seen: Array<{ updating?: string }> = []
        const { session, port } = await connect(makeHost({
          firmwareFor: async () => ({ version: '9.9.9', image, sha256: 'x'.repeat(64) }),
          onDialStatus: (s) => seen.push(s),
        }))
        port.say(hi)
        await vi.advanceTimersByTimeAsync(5)
        port.say({ t: 'fw.accept' })
        await vi.advanceTimersByTimeAsync(20_000)
        port.say({ t: 'fw.progress', written: 1024 })
        await vi.advanceTimersByTimeAsync(20_000)
        expect((session as unknown as { transfer: unknown }).transfer).not.toBeNull()
        await vi.advanceTimersByTimeAsync(11_000)
        expect((session as unknown as { transfer: unknown }).transfer).toBeNull()
        expect(seen.at(-1)?.updating).toBeFalsy()
        port.say(hi)
        await vi.advanceTimersByTimeAsync(5)
        expect(offers(port)).toBe(2)
        await session.stop()
      } finally {
        vi.useRealTimers()
      }
    })

    // The image is read, or fetched, before it is offered. A session stopped or a port closed meanwhile offered it anyway,
    // to no dial: it held the transfer and its 30 s stall timer, and wrote its log lines after the stop, into a folder a
    // spec was removing (devices.spec.ts, ENOTEMPTY on CI, 2026-12-05).
    it.each(['stopped', 'unplugged'] as const)('offers nothing, and holds no transfer, when the dial is %s while its image is read', async (how) => {
      let land: ((found: { version: string; image: Buffer; sha256: string }) => void) | undefined
      const lines: string[] = []
      const { session, port } = await connect(makeHost({
        firmwareFor: () => new Promise((resolve) => { land = resolve }), log: (line) => lines.push(line),
      }))
      port.say(hi)
      await vi.waitFor(() => expect(land).toBeDefined())
      if (how === 'stopped') await session.stop()
      else await port.close('unplugged')
      land!({ version: '9.9.9', image, sha256: 'x'.repeat(64) })
      await settle()
      expect(lines.filter((line) => line.includes('firmware 9.9.9'))).toEqual([])
      expect(offers(port)).toBe(0)
      expect((session as unknown as { transfer: unknown }).transfer).toBeNull()
      await session.stop()
    })

    it('asks for the dial image for a dial whose board read no touch (#5669)', async () => {
      // A user's dial on 0.1.0 said hw "notouch" and was logged "no image channel" on every connect, so it never
      // left 0.1.0. Its board name comes from the dial firmware's own table: it is the dial, and gets the dial's image.
      const lines: string[] = []
      const asked: string[] = []
      const { session, port } = await connect(makeHost({
        firmwareFor: async (_running: string, key: string) => { asked.push(key); return null },
        log: (l: string) => lines.push(l),
      }))
      port.say({ ...hi, hw: 'notouch' })
      await settle()
      expect(asked).toEqual([CIRCLE_OTA_KEY])
      expect(lines.filter((l) => l.includes('no image channel'))).toEqual([])
      await session.stop()
    })

    it('logs "no image channel" once per device, not on every hello', async () => {
      const lines: string[] = []
      const { session, port } = await connect(makeHost({ firmwareFor: async () => null, log: (l: string) => lines.push(l) }))
      for (let i = 0; i < 3; i++) {
        port.say({ ...hi, hw: 'harness-pro', board: 'pro' })
        await settle()
      }
      expect(lines.filter((l) => l.includes('no image channel'))).toHaveLength(1)
      await session.stop()
    })
  })

  it('pro without ota gets no firmware offer', async () => {
    // The standalone Pro firmware says hw "harness-pro" like the old Player-1 Pro build. Without `ota: "v1"`
    // it cannot take an image: no lookup, no transfer.
    const image = Buffer.alloc(2048, 9)
    const firmwareFor = vi.fn(async () => ({ version: '9.9.9', image, sha256: 'x'.repeat(64) }))
    const host = makeHost({ firmwareFor })
    const { session, port } = await connect(host)

    port.say({ t: 'hello', product: 'harness', fw: '0.0.1', proto: 2, mac: 'aa:bb', hw: 'harness-pro', board: 'pro' })
    await settle()

    expect(firmwareFor).not.toHaveBeenCalled()
    expect(port.types()).not.toContain('fw.offer')
    expect((session as unknown as { transfer: unknown }).transfer).toBeNull()
    await session.stop()
  })

  it('pro with ota v1 is offered the harness-pro entry', async () => {
    const image = Buffer.alloc(2048, 9)
    const firmwareFor = vi.fn(async (_v: string, _key: string) => ({ version: '9.9.9', image, sha256: 'x'.repeat(64) }))
    const { session, port } = await connect(makeHost({ firmwareFor }))
    port.say({ t: 'hello', product: 'harness', fw: '0.0.1', proto: 2, mac: 'aa:bb', hw: 'harness-pro', board: 'pro', ota: 'v1' })
    await settle()
    expect(firmwareFor).toHaveBeenCalledWith('0.0.1', 'harness-pro')
    expect(port.types().filter((t) => t === 'fw.offer')).toHaveLength(1)
    await session.stop()
  })

  // A Pro accepts at once, and only then draws the whole of its update screen: the first 16 KB came in the middle of that, its port went, and it started
  // again (usj.reset, #4851; 2026-12-30).
  it.each([['sends the first of an image 300 ms after it was accepted', false], ['and none of one that is over by then', true]] as const)('%s', async (_what, isOver) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    onTestFinished(() => { vi.useRealTimers() })
    const { session, port } = await connect(makeHost({ firmwareFor: async () => ({ version: '9.9.9', image: Buffer.alloc(2_048, 9), sha256: 'x'.repeat(64) }) }))
    const slices = () => port.frames.length - port.sent.length
    port.say({ t: 'hello', product: 'harness', fw: '0.0.1', proto: 2, mac: 'aa:bb', hw: 'harness-pro', board: 'pro', ota: 'v1' })
    await vi.advanceTimersByTimeAsync(5)
    const before = slices()
    port.say({ t: 'fw.accept' })
    await vi.advanceTimersByTimeAsync(290)
    expect(slices()).toBe(before)
    if (isOver) port.say({ t: 'fw.error', message: 'no' })
    await vi.advanceTimersByTimeAsync(20)
    expect(slices() > before).toBe(!isOver)
    await session.stop()
  })

  it('a pro ota v1 session rewinds on fw.progress with resend and prefixes offsets', async () => {
    const image = Buffer.alloc(100_000, 9)
    const { session, port } = await connect(makeHost({ firmwareFor: async () => ({ version: '9.9.9', image, sha256: 'x'.repeat(64) }) }))
    port.say({ t: 'hello', product: 'harness', fw: '0.0.1', proto: 2, mac: 'aa:bb', hw: 'harness-pro', board: 'pro', ota: 'v1' })
    await settle()
    port.say({ t: 'fw.accept' })
    await settle()
    const xfer = (session as unknown as { transfer: { onResend: (n: number) => Promise<void> } }).transfer
    const spy = vi.spyOn(xfer, 'onResend')
    port.say({ t: 'fw.progress', written: 8188, resend: true })
    await settle()
    expect(spy).toHaveBeenCalledWith(8188)
    await session.stop()
  })

  it('max with ota v1 is offered the harness-max entry', async () => {
    const image = Buffer.alloc(2048, 9)
    const firmwareFor = vi.fn(async (_v: string, _key: string) => ({ version: '9.9.9', image, sha256: 'x'.repeat(64) }))
    const { session, port } = await connect(makeHost({ firmwareFor }))
    port.say({ t: 'hello', product: 'harness', fw: '0.0.1', proto: 2, mac: 'aa:bb', hw: 'harness-max', board: 'max', ota: 'v1' })
    await settle()
    expect(firmwareFor).toHaveBeenCalledWith('0.0.1', 'harness-max')
    expect(port.types().filter((t) => t === 'fw.offer')).toHaveLength(1)
    await session.stop()
  })

  it('a max with ota v1 and no harness-max image is offered nothing', async () => {
    // The guard for the hello's flip: before the first harness-max image is published, firmwareFor finds no
    // entry, so there is no offer, no transfer and no firmware log line, only the greeting.
    const lines: string[] = []
    const firmwareFor = vi.fn(async (_v: string, _k: string) => null)
    const { session, port } = await connect(makeHost({ firmwareFor, log: (l: string) => lines.push(l) }))
    port.say({ t: 'hello', product: 'harness', fw: '0.1.0', proto: 2, mac: 'aa:bb', hw: 'harness-max', board: 'max', ota: 'v1' })
    await settle()
    expect(firmwareFor).toHaveBeenCalledWith('0.1.0', 'harness-max')
    expect(port.types()).not.toContain('fw.offer')
    expect((session as unknown as { transfer: unknown }).transfer).toBeNull()
    expect(lines.filter((l) => l.startsWith('cable: dial aa:bb on fw 0.1.0 proto 2 hw harness-max board max'))).toHaveLength(1)
    expect(lines.filter((l) => l.includes('offering firmware') || l.includes('no image channel'))).toEqual([])
    await session.stop()
  })

  it('a max without ota is offered nothing and says so once', async () => {
    const lines: string[] = []
    const firmwareFor = vi.fn(async () => null)
    const { session, port } = await connect(makeHost({ firmwareFor, log: (l: string) => lines.push(l) }))
    for (let i = 0; i < 2; i++) {
      port.say({ t: 'hello', product: 'harness', fw: '0.0.1', proto: 2, mac: 'aa:bb', hw: 'harness-max', board: 'max' })
      await settle()
    }
    expect(firmwareFor).not.toHaveBeenCalled()
    expect(lines.filter((l) => l === 'cable: not offering firmware — board "max" has no image channel')).toHaveLength(1)
    await session.stop()
  })

  it('a max ota v1 session rewinds on fw.progress with resend and prefixes offsets', async () => {
    const image = Buffer.alloc(100_000, 9)
    const { session, port } = await connect(makeHost({ firmwareFor: async () => ({ version: '9.9.9', image, sha256: 'x'.repeat(64) }) }))
    port.say({ t: 'hello', product: 'harness', fw: '0.0.1', proto: 2, mac: 'aa:bb', hw: 'harness-max', board: 'max', ota: 'v1' })
    await settle()
    const offered = port.frames.length
    port.say({ t: 'fw.accept' })
    // Once it has drawn its update screen.
    await vi.waitFor(() => expect(port.frames.length).toBeGreaterThan(offered + 1))
    const xfer = (session as unknown as { transfer: { onResend: (n: number) => Promise<void> } }).transfer
    const spy = vi.spyOn(xfer, 'onResend')
    const before = port.frames.length
    port.say({ t: 'fw.progress', written: 8188, resend: true })
    await settle()
    expect(spy).toHaveBeenCalledWith(8188)
    // The first slice after the rewind leads with its offset, as the Pro's does, so the Max's flash writer can place it.
    const slices: Buffer[] = []
    const decoder = new CableDecoder()
    for (const frame of port.frames.slice(before)) decoder.feed(Buffer.from(frame), (f) => { if (f.type === CableType.Fw) slices.push(Buffer.from(f.payload)) })
    expect(slices[0].readUInt32LE(0)).toBe(8188)
    await session.stop()
  })

  it('hw harness-pro without board is not offered', async () => {
    const firmwareFor = vi.fn(async () => null)
    const { session, port } = await connect(makeHost({ firmwareFor }))
    port.say({ t: 'hello', product: 'harness', fw: '0.0.1', proto: 2, mac: 'aa:bb', hw: 'harness-pro' })
    await settle()
    expect(firmwareFor).not.toHaveBeenCalled()
    await session.stop()
  })

  it('reports the board it greeted with, and omits it for a round', async () => {
    const seen: Array<{ board?: string }> = []
    const { session, port } = await connect(makeHost({ onDialStatus: (s) => seen.push(s) }))
    port.say({ t: 'hello', product: 'harness', fw: '0.0.1', proto: 2, mac: 'aa:bb', hw: 'harness-pro', board: 'pro' })
    await vi.waitFor(() => expect(seen.at(-1)?.board).toBe('pro'))
    await session.stop()
  })

  it('a round hello still gets its offer', async () => {
    const image = Buffer.alloc(2048, 9)
    const firmwareFor = vi.fn(async () => ({ version: '9.9.9', image, sha256: 'x'.repeat(64) }))
    const host = makeHost({ firmwareFor })
    const { session, port } = await connect(host)

    port.say({ t: 'hello', product: 'harness', fw: '0.0.1', proto: 2, mac: 'aa:bb', hw: 'cst816s' })
    await settle()

    expect(firmwareFor).toHaveBeenCalledWith('0.0.1', 'commander')
    expect(port.types().filter((t) => t === 'fw.offer')).toHaveLength(1)
    await session.stop()
  })

  it('asks for a fresh release on a new dial, image or connection, and lets keepalives reuse one', async () => {
    const firmwareFor = vi.fn(async (_v: string, _key: string, _keepalive?: boolean) => null)
    const ports: LoopbackPort[] = []
    const session = new CableSession(makeHost({ firmwareFor }), tmpLog(), async (onData, onClosed) => {
      const p = new LoopbackPort(onData, onClosed)
      ports.push(p)
      return p
    })
    session.start()
    await vi.waitFor(() => expect(ports).toHaveLength(1))
    const hi = { t: 'hello', product: 'harness', fw: '0.0.1', proto: 2, mac: 'aa:bb' }
    for (const hello of [hi, hi, hi, { ...hi, fw: '0.0.2' }, { ...hi, fw: '0.0.2' }, { ...hi, fw: '0.0.2', mac: 'cc:dd' }]) {
      ports[0].say(hello)
      await settle()
    }
    await ports[0].close('unplugged')
    await vi.waitFor(() => expect(ports).toHaveLength(2), NEXT_TICKS)
    ports[1].say({ ...hi, fw: '0.0.2', mac: 'cc:dd' })
    await settle()
    expect(firmwareFor.mock.calls).toEqual([
      ['0.0.1', 'commander'], ['0.0.1', 'commander', true], ['0.0.1', 'commander', true],
      ['0.0.2', 'commander'], ['0.0.2', 'commander', true], ['0.0.2', 'commander'],
      ['0.0.2', 'commander'],
    ])
    await session.stop()
  })

  it('offers the image to a SECOND dial, even after a first one took it', async () => {
    // Found in the field: one dial updated, was unplugged, and a second still on the old image was plugged
    // into the same daemon and never offered anything. `offered` held bare version strings, so it was a
    // statement about the IMAGE rather than about the board — the second dial was refused because that
    // version had been offered to someone else, and nothing in the log said so.
    const image = Buffer.alloc(2048, 9)
    const host = makeHost({
      firmwareFor: async () => ({ version: '9.9.9', image, sha256: 'x'.repeat(64) }),
    })
    const { session, port } = await connect(host)

    port.say({ t: 'hello', product: 'harness', fw: '0.0.1', proto: 2, mac: 'aa:bb' })
    await settle()
    expect(port.types().filter((t) => t === 'fw.offer')).toHaveLength(1)

    // The first dial takes it and reboots. Without this the transfer is still in flight and the guard
    // that refuses a SECOND concurrent offer would be what answers below — a different rule, and the
    // wrong one to be testing here.
    port.say({ t: 'fw.done' })
    await settle()

    // A different board, same daemon, same port — the port does not close when a dial reboots, which is
    // why the session's memory of what it has offered outlives the dial it offered to.
    port.sent.length = 0
    port.say({ t: 'hello', product: 'harness', fw: '0.0.1', proto: 2, mac: 'cc:dd' })
    await settle()
    expect(port.types().filter((t) => t === 'fw.offer')).toHaveLength(1)
    await session.stop()
  })

  it('does not wedge forever when opening the port hangs', async () => {
    // The `opening` guard keeps two opens from racing on one tty — a race that once left five read loops
    // shredding a single byte stream. But a guard released only when the attempt FINISHES is a guard held
    // forever by an attempt that never does, and the dial is then gone until the daemon is restarted:
    // no error, no retry, no line in the log saying why. Seen once in the field — the link closed and
    // nothing tried again for twelve minutes, after the dial re-enumerated mid-flash.
    vi.useFakeTimers()
    try {
      let attempts = 0
      const session = new CableSession(makeHost(), tmpLog(), async (onData, onClosed) => {
        attempts += 1
        if (attempts === 1) return new Promise<never>(() => {})   // the hang
        return new LoopbackPort(onData, onClosed)
      })
      session.start()
      // Comfortably past OPEN_TIMEOUT_MS plus the reopen tick. It used to advance exactly 20s, which was
      // fine while the budget was 8s and became a coin toss the moment the budget itself became 20 —
      // the retry lands after the deadline, not on it.
      await vi.advanceTimersByTimeAsync(35_000)

      expect(attempts).toBeGreaterThan(1)
      await session.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  describe('a dial this account cannot open', () => {
    const NO_DIALOUT = NO_ACCESS('dialout')

    /** One open per outcome, REOPEN_EVERY_MS apart: a failure, or 'port' for one that opens. */
    async function tryOpens(outcomes: Array<Error | 'port'>) {
      const seen: DialStatus[] = []
      const lines: string[] = []
      let port: LoopbackPort | undefined
      let attempts = 0
      const host = makeHost({ onDialStatus: (s) => seen.push(s), log: (l) => lines.push(l) })
      const session = new CableSession(host, tmpLog(), async (onData, onClosed) => {
        const outcome = outcomes[attempts++]
        if (outcome === 'port') return (port = new LoopbackPort(onData, onClosed))
        throw outcome
      })
      session.start()
      await settle()
      for (let i = 1; i < outcomes.length; i++) { vi.advanceTimersByTime(2_000); await settle() }
      expect(attempts).toBe(outcomes.length)
      return { session, seen, lines, port }
    }

    const said = (lines: string[], why: string) => lines.filter((l) => l === `cable: cannot open the dial: ${why}`).length

    it('shows what to do, once', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
      try {
        const denied = () => new PortAccessError(NO_DIALOUT)
        const { session, seen, lines } = await tryOpens([denied(), denied(), denied()])
        expect(seen).toEqual([{ attached: false, problem: 'No access to the dial. Run: sudo usermod -aG dialout $USER, then log out and in.' }])
        expect(said(lines, NO_DIALOUT)).toBe(1)
        await session.stop()
      } finally { vi.useRealTimers() }
    })

    it('the problem changes with the login', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
      try {
        const { session, seen, lines } = await tryOpens([
          new PortAccessError(NO_DIALOUT), new PortAccessError(NO_DIALOUT),
          new PortAccessError(NO_ACCESS_YET), new PortAccessError(NO_ACCESS_YET),
        ])
        expect(seen).toEqual([{ attached: false, problem: NO_DIALOUT }, { attached: false, problem: NO_ACCESS_YET }])
        expect(said(lines, NO_DIALOUT)).toBe(1)
        expect(said(lines, NO_ACCESS_YET)).toBe(1)
        await session.stop()
      } finally { vi.useRealTimers() }
    })

    it('the problem goes when the failure is another one, and when the port opens', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
      try {
        const { session, seen, port } = await tryOpens([
          new PortAccessError(NO_DIALOUT), new Error('busy'), new PortAccessError(NO_DIALOUT), 'port',
        ])
        expect(seen).toEqual([
          { attached: false, problem: NO_DIALOUT }, { attached: false },
          { attached: false, problem: NO_DIALOUT }, { attached: false },
        ])
        port!.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.0.90', proto: 3 })
        await vi.waitFor(() => expect(seen.at(-1)).toMatchObject({ attached: true, mac: 'aa:bb' }))
        await session.stop()
      } finally { vi.useRealTimers() }
    })

    it('another failure is logged each time, as before', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
      try {
        // The line names the failure's kind, never its words.
        const busy = () => Object.assign(new Error('busy'), { code: 'EBUSY' })
        const { session, seen, lines } = await tryOpens([busy(), busy(), busy()])
        expect(said(lines, 'EBUSY')).toBe(3)
        expect(seen).toEqual([])
        await session.stop()
      } finally { vi.useRealTimers() }
    })
  })

  it('brings the dial to the agent the window opened', async () => {
    const host = makeHost()
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()
    port.sent.length = 0

    await session.followApp('', 'a2')
    await settle()

    expect(port.sent.filter((m) => m.t === 'focus').map((m) => m.agentId)).toEqual(['a2'])
    await session.stop()
  })

  it('pushes the ring BEFORE the focus that needs it', async () => {
    // Reported from the desk: clicking a rail agent that has NO tile yet moves the window and leaves the
    // dial where it was — often, not always.
    //
    // A focus names a tile the dial has to centre, and the dial centres only what its ring WALKS; an
    // agent with no tile can be sitting off that ring entirely, where the device drops the focus with
    // nothing to move to. The click is what changes the ring — it opens a tile — so the list and the
    // focus are one transaction, and the list has to go first.
    let agents: CableAgent[] = [{ id: 'a1', name: 'one' }, { id: 'a2', name: 'two' }]
    const { session, port } = await connect(makeHost({ listAgents: async () => agents }))
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()
    port.sent.length = 0

    agents = [{ id: 'a2', name: 'two' }, { id: 'a1', name: 'one' }]   // the click re-shaped the desk
    await session.followApp('', 'a2')
    await settle()

    const order = port.types().filter((t) => t === 'agents.end' || t === 'focus')
    expect(order[0]).toBe('agents.end')                      // the ring the focus lands on, first
    expect(order).toContain('focus')
    expect(port.sent.filter((m) => m.t === 'focus').every((m) => m.agentId === 'a2')).toBe(true)
    await session.stop()
  })

  it('hands an open to the host with why the dial sent it — a tap says nothing, a question says so', async () => {
    // A question screen that came up on its own opens with reason 'question'; the window then only brings
    // the agent forward. A tap carries no reason, and so does anything the daemon does not know.
    const host = makeHost()
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()

    port.say({ t: 'agent.open', agentId: 'a2' })
    port.say({ t: 'agent.open', agentId: 'a2', reason: 'question' })
    port.say({ t: 'agent.open', agentId: 'a2', reason: 'whim' })
    await settle()

    expect(vi.mocked(host.openAgent).mock.calls).toEqual([['a2', undefined], ['a2', 'question'], ['a2', undefined]])
    await session.stop()
  })

  it("never echoes the dial's own move back at it", async () => {
    // THE RING: the dial's carousel reports `focus` up, the daemon hands that to the window, the window
    // opens that agent's terminal, and a window opening a terminal is exactly what calls followApp. Left
    // unguarded that answers the dial with the move it just made. It settles today only because the far
    // end does not re-report a carousel that never moved — a property of its UI, not of this protocol.
    const host = makeHost()
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()

    port.say({ t: 'focus', agentId: 'a2' })   // the dial moved itself
    await settle()
    port.sent.length = 0

    await session.followApp('', 'a2')          // the window caught up
    await settle()

    expect(port.sent.filter((m) => m.t === 'focus')).toEqual([])
    await session.stop()
  })

  it('says again where the window is looking after the list is re-sorted', async () => {
    stillClock()
    // The gap left by making re-anchors silent: the dial rebuilds when a re-sorted list lands, and if it
    // lands on the wrong tile nobody notices. Measured — a swipe pulled `a2` into a pane, the window
    // showed `a2`, the dial sat on the first agent. The daemon is the only side that knows both, so it
    // repeats itself after every push.
    let agents: CableAgent[] = [{ id: 'a1', name: 'one' }, { id: 'a2', name: 'two' }]
    const { session, port } = await connect(makeHost({ listAgents: async () => agents }))
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', ...ECHOING })
    await settle()

    await session.followApp('', 'a2')          // the window is on a2
    await settle()
    port.sent.length = 0

    agents = [{ id: 'a2', name: 'two' }, { id: 'a1', name: 'one' }]   // the desk re-sorted the ring
    port.say({ t: 'focus', agentId: 'a1' })    // and the dial drifted onto another tile
    await settle()
    await session.pushAgents()
    await settle()

    expect(port.sent.filter((m) => m.t === 'focus').map((m) => m.agentId)).toEqual(['a2'])
    await session.stop()
  })

  it('a re-push after the window FOLLOWED the dial does not send it back', async () => {
    // Reported from the desk as a tile going 3 → 4 → 3 → 4 on its own.
    //
    // There were two memories of the same fact: where the dial was, and what the window last said. When
    // the window follows the DIAL, followApp returns early — the dial is already there — so the window's
    // memory kept an OLDER agent, and the next list push re-asserted that stale one. The dial jumped back
    // to it, the window's next report pulled it forward, and the two took turns.
    let agents: CableAgent[] = [{ id: 'a3', name: 'three' }, { id: 'a4', name: 'four' }]
    const { session, port } = await connect(makeHost({ listAgents: async () => agents }))
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()

    await session.followApp('', 'a3')     // the window led: both screens on a3
    await settle()

    port.say({ t: 'focus', agentId: 'a4' })   // a hand turns the dial to a4
    await settle()
    await session.followApp('', 'a4')          // the window follows — early return, nothing commanded
    await settle()
    port.sent.length = 0

    agents = [{ id: 'a4', name: 'four' }, { id: 'a3', name: 'three' }]   // the desk re-sorts the ring
    await session.pushAgents()
    await settle()

    // The re-assert says a4 — where both screens actually are — and never a3.
    expect(port.sent.filter((m) => m.t === 'focus').map((m) => m.agentId)).toEqual(['a4'])
    await session.stop()
  })

  it('a swipe made DURING a slow machine switch still reaches the window', async () => {
    stillClock()
    // Measured on the real desk: selecting a remote machine took ten seconds, and for all ten every dial
    // report was discarded as "the window is mid-switch". The dial walked on, the window stayed put, and
    // the two screens named different agents with nothing left to correct them.
    //
    // The repaint this guards against answers the command at once. A hand, seconds later, does not.
    let finishSelection!: () => void
    const gate = new Promise<void>((resolve) => { finishSelection = resolve })
    const focus = vi.fn()
    const host = makeHost({
      focus,
      selectMachine: vi.fn(async () => { await gate; return { ok: true as const } }),
    })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', ...ECHOING })
    await settle()

    const following = session.followApp('remote-machine', 'r1')
    await settle()
    port.say({ t: 'focus', agentId: 'a1' })      // the switch's own repaint: discarded
    await settle()
    expect(focus).not.toHaveBeenCalled()

    vi.setSystemTime(Date.now() + 5_000)          // the switch is still going
    port.say({ t: 'focus', agentId: 'a2' })      // …and a hand turns the dial
    await settle()
    expect(focus).toHaveBeenCalledWith('a2')

    finishSelection()
    await following
    await session.stop()
  })

  it('a swipe a second after the window clicked is a SWIPE, not an echo', async () => {
    // This window was 4s for one afternoon, to catch a re-anchor the dial should never have reported in
    // the first place. It caught real swipes instead: click something in the window, turn the dial within
    // four seconds, and the move vanished — the two screens then sat on different agents with nothing to
    // correct them, which is exactly the report that followed.
    //
    // The echo is stopped at its source now: a dial told where to look moves through code, and a move made
    // by code is not reported at all. So a report arriving a second later is a hand.
    const focus = vi.fn()
    const { session, port } = await connect(makeHost({ focus }))
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()

    await session.followApp('', 'a2')
    await settle()
    focus.mockClear()

    vi.setSystemTime(Date.now() + 1_000)
    port.say({ t: 'focus', agentId: 'a1' })
    await settle()

    expect(focus).toHaveBeenCalledWith('a1')
    vi.useRealTimers()
    await session.stop()
  })

  it('ignores stale dial focus while the app switches to a remote machine', async () => {
    stillClock()
    let selected = 'mac-local'
    let finishSelection!: () => void
    const selectionGate = new Promise<void>((resolve) => { finishSelection = resolve })
    const host = makeHost({
      selectedMachine: () => selected,
      selectMachine: vi.fn(async (machineId: string) => {
        await selectionGate
        selected = machineId
        return { ok: true as const }
      }),
    })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', ...ECHOING })
    await settle()

    const following = session.followApp('remote-machine', 'r1')
    await settle()
    port.say({ t: 'focus', agentId: 'a1' }) // old tile reported while the list is rebuilding
    await settle()
    expect(host.focus).not.toHaveBeenCalled()

    finishSelection()
    await following
    expect(port.sent.filter((m) => m.t === 'focus').map((m) => m.agentId)).toContain('r1')

    port.say({ t: 'focus', agentId: 'a1' }) // stale old tile, delivered just after the switch completed
    await settle()
    expect(host.focus).not.toHaveBeenCalled()

    port.say({ t: 'focus', agentId: 'r1' }) // echo of the app-driven focus
    await settle()
    expect(host.focus).not.toHaveBeenCalled()

    port.say({ t: 'focus', agentId: 'r2' }) // a real subsequent dial move
    await settle()
    expect(host.focus).toHaveBeenCalledWith('r2')
    await session.stop()
  })

  it('sends the focus without waiting for the new machine\'s history', async () => {
    // THE BUG, measured on the desk: clicking from a local agent to a remote one left the dial on the old
    // tile for 1.5 s. `selectMachine` awaited `pushRestores`, and a restore asks every agent's own machine
    // what it was last doing — one cloud round trip per remote agent, in a serial loop, ahead of the one
    // frame the person was actually waiting for. History is `restore: true`; it can land afterwards.
    let releaseHistory!: () => void
    const history = new Promise<void>((resolve) => { releaseHistory = resolve })
    let selected = 'mac-local'
    const host = makeHost({
      selectedMachine: () => selected,
      selectMachine: vi.fn(async (machineId: string) => { selected = machineId; return { ok: true as const } }),
      listAgents: async () => [{ id: 'r1', name: 'Remote Claude', engine: 'claude' }],
      recentSummaries: async () => { await history; return [{ recap: 'shipped it', text: 'shipped it' }] },
    })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()

    await session.followApp('remote-machine', 'r1')

    expect(port.sent.filter((m) => m.t === 'focus').map((m) => m.agentId)).toContain('r1')
    expect(port.types()).not.toContain('summary')   // nothing of the history has been waited on

    releaseHistory()
    await vi.waitFor(() => expect(port.types()).toContain('summary'))
    await session.stop()
  })

  it('does not bounce a local app selection back to the previous remote agent', async () => {
    stillClock()
    let selected = 'remote-machine'
    let finishSelection!: () => void
    const selectionGate = new Promise<void>((resolve) => { finishSelection = resolve })
    const host = makeHost({
      selectedMachine: () => selected,
      selectMachine: vi.fn(async (machineId: string) => {
        await selectionGate
        selected = machineId
        return { ok: true as const }
      }),
    })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', ...ECHOING })
    await settle()

    const following = session.followApp('mac-local', 'a2')
    await settle()
    port.say({ t: 'focus', agentId: 'r1' })
    await settle()
    expect(host.focus).not.toHaveBeenCalled()

    finishSelection()
    await following
    port.say({ t: 'focus', agentId: 'r1' }) // late report from the previous remote tile
    await settle()
    expect(host.focus).not.toHaveBeenCalled()

    port.say({ t: 'focus', agentId: 'a2' }) // acknowledgement of the commanded local tile
    await settle()
    port.say({ t: 'focus', agentId: 'r2' }) // subsequent physical dial move still works
    await settle()
    expect(host.focus).toHaveBeenCalledTimes(1)
    expect(host.focus).toHaveBeenCalledWith('r2')
    await session.stop()
  })

  it('focuses a remote pane before its machine connection answers', async () => {
    let selected = 'mac-local'
    let finishSelection!: () => void
    const gate = new Promise<void>(resolve => { finishSelection = resolve })
    const selectMachine = vi.fn(async (machineId: string) => {
      await gate
      selected = machineId
      return { ok: true as const }
    })
    const { session, port } = await connect(makeHost({
      selectedMachine: () => selected,
      selectMachine,
      listAgents: async () => [...AGENTS, { id: 'r1', name: 'Remote pane', machineId: 'remote-machine' }],
    }))
    let following: Promise<void> | undefined
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await settle()
      port.sent.length = 0
      following = session.followApp('remote-machine', 'r1')
      await settle()
      expect(selectMachine).toHaveBeenCalledWith('remote-machine')
      expect(selected).toBe('mac-local')
      expect(port.sent.filter(m => m.t === 'focus')).toEqual([{ t: 'focus', agentId: 'r1' }])
    } finally {
      finishSelection()
      await following
      await session.stop()
    }
  })

  it('follows the newest pane without waiting for an older machine selection', async () => {
    let selected = 'mac-local'
    let finishFirstSelection!: () => void
    const firstSelectionGate = new Promise<void>((resolve) => { finishFirstSelection = resolve })
    let selections = 0
    const host = makeHost({
      selectedMachine: () => selected,
      selectMachine: vi.fn(async (machineId: string) => {
        selections += 1
        if (selections === 1) await firstSelectionGate
        selected = machineId
        return { ok: true as const }
      }),
    })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()
    port.sent.length = 0

    const oldSelection = session.followApp('remote-machine', 'r1')
    await settle()
    port.sent.length = 0
    const newestSelection = session.followApp('mac-local', 'a2')
    try {
      await settle()
      expect(port.sent.filter((m) => m.t === 'focus').map((m) => m.agentId)).toEqual(['a2'])
      finishFirstSelection()
      await Promise.all([oldSelection, newestSelection])
      expect(port.sent.filter((m) => m.t === 'focus').map((m) => m.agentId)).toEqual(['a2'])
      expect(port.sent.filter((m) => m.t === 'machine.selected').map((m) => m.machineId)).toEqual(['mac-local'])
      expect(selected).toBe('mac-local')
    } finally {
      finishFirstSelection()
      await Promise.all([oldSelection, newestSelection])
      await session.stop()
    }
  })

  it.each([{ selections: ['a2'] }, { selections: ['a1', 'a2'] }])('delivers the latest focus when $selections supersedes an unsent selection', async ({ selections }) => {
    const { session, port, host } = await connect()
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await settle()
      port.sent.length = 0
      let finish!: () => void
      vi.spyOn(host, 'listAgents').mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(AGENTS) }))
      const first = session.followApp('mac-local', 'a2')
      await vi.waitFor(() => expect(finish).toBeDefined())
      const pending = selections.map(agentId => session.followApp('mac-local', agentId))
      finish()
      await Promise.all([first, ...pending])
      expect(port.sent.filter(m => m.t === 'focus')).toEqual([{ t: 'focus', agentId: 'a2' }])
    } finally { await session.stop() }
  })

  it('settles the machine wheel when a newer pane uses the same pending connection', async () => {
    let selected = 'mac-local'
    let finish!: () => void
    const gate = new Promise<void>(resolve => { finish = resolve })
    const selectMachine = vi.fn(async (machineId: string) => {
      await gate
      selected = machineId
      return { ok: true as const }
    })
    const { session, port } = await connect(makeHost({ selectedMachine: () => selected, selectMachine }))
    const pending: Promise<void>[] = []
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await settle()
      pending.push(session.followApp('remote-machine', 'r1'))
      await settle()
      port.sent.length = 0
      pending.push(session.followApp('remote-machine', 'r2'))
      await settle()
      expect(port.sent.filter(m => m.t === 'focus')).toEqual([{ t: 'focus', agentId: 'r2' }])
      finish()
      await Promise.all(pending)
      expect(selectMachine).toHaveBeenCalledTimes(1)
      expect(port.sent.filter(m => m.t === 'machines.end').at(-1)).toMatchObject({ selected: 'remote-machine' })
      expect(port.sent.filter(m => m.t === 'focus')).toEqual([{ t: 'focus', agentId: 'r2' }])
    } finally { finish(); await Promise.all(pending); await session.stop() }
  })

  it.each(['refused', 'throws', 'disconnected'])(
    'keeps pane focus independent when a remote attachment is %s', async outcome => {
      let finish!: () => void
      const gate = new Promise<void>(resolve => { finish = resolve })
      const log = vi.fn()
      const { session, port } = await connect(makeHost({
        log,
        selectMachine: async () => {
          await gate
          if (outcome === 'throws') throw new Error('connection lost')
          if (outcome === 'refused') return { ok: false, code: 'UNREACHABLE', message: 'Remote unavailable' }
          return { ok: true }
        },
      }))
      let following: Promise<void> | undefined
      try {
        port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
        await settle()
        port.sent.length = 0
        following = session.followApp('remote-machine', 'r1')
        await settle()
        expect(port.sent.filter(m => m.t === 'focus')).toEqual([{ t: 'focus', agentId: 'r1' }])
        if (outcome === 'disconnected') await port.close()
        finish()
        await following
        if (outcome === 'disconnected') {
          expect(port.sent).toEqual([{ t: 'focus', agentId: 'r1' }])
        } else {
          if (outcome === 'refused') expect(port.sent).toContainEqual(expect.objectContaining({ t: 'machine.error', code: 'UNREACHABLE' }))
          else expect(log).toHaveBeenCalledWith('cable: could not follow app machine (Error)')
          await session.followApp('mac-local', 'a2')
          expect(port.sent.filter(m => m.t === 'focus').at(-1)).toEqual({ t: 'focus', agentId: 'a2' })
        }
      } finally { finish(); await following; await session.stop() }
    },
  )

  it('forwards a whole stroke, including the reports that carry no travel', async () => {
    // The ends of a stroke are the point of the message, not padding around it: a `down` with nothing in
    // it is what stops a fling still running on the far side, and an `up` with nothing in it is a finger
    // that came to rest before it lifted and must land as a stop rather than a throw. A forwarder that
    // "optimised away" the empty ones would leave the window holding a drag forever.
    const host = makeHost()
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()

    port.say({ t: 'scroll', phase: 'down', dy: 0 })
    port.say({ t: 'scroll', phase: 'move', dy: 12 })
    port.say({ t: 'scroll', phase: 'up', dy: 3, v: -1800 })
    await settle()

    expect(host.scrolled).toHaveBeenNthCalledWith(1, 'down', 0, 0)
    expect(host.scrolled).toHaveBeenNthCalledWith(2, 'move', 12, 0)
    expect(host.scrolled).toHaveBeenNthCalledWith(3, 'up', 3, -1800)
    await session.stop()
  })

  it('takes a travel that is not finite as none and holds a huge one to the bound, logging once per stroke', async () => {
    // `"dy":1e999` parses to Infinity: forwarded, it became a scroll that never ends in VS Code's terminal and
    // a null in Harness's windows. The frame still carries its phase, so the stroke keeps its two ends.
    const lines: string[] = []
    const host = makeHost({ log: (line) => lines.push(line) })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()
    const scrollLogs = () => lines.filter((line) => line.startsWith('cable: scroll'))

    port.sayText('{"t":"scroll","phase":"down","dy":0}')
    port.sayText('{"t":"scroll","phase":"move","dy":1e999}')
    port.sayText('{"t":"scroll","phase":"move","dy":-1e999}')
    port.sayText('{"t":"scroll","phase":"move","dy":1e300}')
    port.sayText('{"t":"scroll","phase":"up","dy":-1e300,"v":1e999}')
    await settle()

    expect(host.scrolled).toHaveBeenNthCalledWith(1, 'down', 0, 0)
    expect(host.scrolled).toHaveBeenNthCalledWith(2, 'move', 0, 0)
    expect(host.scrolled).toHaveBeenNthCalledWith(3, 'move', 0, 0)
    expect(host.scrolled).toHaveBeenNthCalledWith(4, 'move', 1000, 0)
    expect(host.scrolled).toHaveBeenNthCalledWith(5, 'up', -1000, 0)
    expect(scrollLogs()).toHaveLength(1)

    // A new stroke may log again, and a normal one passes as it came.
    port.sayText('{"t":"scroll","phase":"down","dy":0}')
    port.sayText('{"t":"scroll","phase":"move","dy":12}')
    port.sayText('{"t":"scroll","phase":"up","dy":3,"v":-1800}')
    port.sayText('{"t":"scroll","phase":"down","dy":1e999}')
    await settle()

    expect(host.scrolled).toHaveBeenNthCalledWith(7, 'move', 12, 0)
    expect(host.scrolled).toHaveBeenNthCalledWith(8, 'up', 3, -1800)
    expect(host.scrolled).toHaveBeenNthCalledWith(9, 'down', 0, 0)
    expect(scrollLogs()).toHaveLength(2)
    await session.stop()
  })

  it('holds a huge velocity to the bound, logging it as a bounded report', async () => {
    // hn plays a fling's velocity as an f32 (tui/src/dial.rs): `"v":1e300` is Infinity there, a fling that never
    // decays. Every dial firmware caps its speed at 6000 px/s, so the bound takes nothing from a real throw.
    const lines: string[] = []
    const host = makeHost({ log: (line) => lines.push(line) })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()

    port.sayText('{"t":"scroll","phase":"down","dy":0}')
    port.sayText('{"t":"scroll","phase":"up","dy":0,"v":1e300}')
    port.sayText('{"t":"scroll","phase":"down","dy":0}')
    port.sayText('{"t":"scroll","phase":"up","dy":0,"v":-6000}')
    await settle()

    expect(host.scrolled).toHaveBeenNthCalledWith(2, 'up', 0, 10_000)
    expect(host.scrolled).toHaveBeenNthCalledWith(4, 'up', 0, -6000)
    expect(lines.filter((line) => line.startsWith('cable: scroll'))).toHaveLength(1)
    await session.stop()
  })

  it('drops a stroke whose phase is not one of the three', async () => {
    // The dial is the only thing that speaks this today, but the decoder hands up whatever arrives, and a
    // phase nobody understands must not reach the window as a drag it can never close.
    const host = makeHost()
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()

    port.say({ t: 'scroll', phase: 'sideways', dy: 40 })
    await settle()

    expect(host.scrolled).not.toHaveBeenCalled()
    await session.stop()
  })

  it('forwards Finder as a distinct surface without focusing or typing into an agent', async () => {
    const form = vi.fn(async () => ({ ok: true, active: true, title: 'Find Harness', revision: 1 }))
    const host = makeHost({ form }), { session, port } = await connect(host)
    try {
      port.say({ t: 'form', formId: 'find-one', requestId: 'request-one', op: 'open', surface: 'find' })
      await vi.waitFor(() => expect(port.types()).toContain('form.state'))
      expect(form).toHaveBeenCalledWith({ formId: 'find-one', op: 'open', surface: 'find', revision: undefined, delta: undefined })
      expect(host.focus).not.toHaveBeenCalled(); expect(host.sendTurn).not.toHaveBeenCalled()
      expect(port.sent.at(-1)).toMatchObject({ formId: 'find-one', requestId: 'request-one', title: 'Find Harness' })
    } finally { await session.stop() }
  })

  it('uses spoken form text only as a pinned query, never a task', async () => {
    const form = vi.fn(async (c: import('./windowForm.js').FormCommand) => ({
      ok: true, active: true, canQuery: true, queryId: c.queryId, revision: 2,
    }))
    const route = vi.fn(), routeInWindow = vi.fn()
    const host = makeHost({ form, route, routeInWindow, transcribe: async () => transcription('Codex.') })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'voice.begin', formId: 'form-one', formRevision: 2, uploadId: 'speech' })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end' })
      await vi.waitFor(() => expect(port.types()).toContain('voice.form'))
      expect(form.mock.calls.map(([c]) => c.op)).toEqual(['query.begin', 'query', 'query.cancel'])
      expect(form).toHaveBeenCalledWith({ op: 'query', formId: 'form-one', revision: 2, queryId: 'speech', text: 'Codex.' })
      expect(host.sendTurn).not.toHaveBeenCalled(); expect(route).not.toHaveBeenCalled(); expect(routeInWindow).not.toHaveBeenCalled()
      expect(port.sent.at(-1)).toMatchObject({ t: 'voice.form', uploadId: 'speech', formId: 'form-one' })
    } finally { await session.stop() }
  })

  it.each([{ formId: 17 }, { formId: 'form-one', formRevision: 2, agentId: 'a1' },
    { formId: 'form-one', formRevision: -1 }, { formRevision: 2 }])('malformed form voice cannot fall back to routing: %j', async metadata => {
    const transcribe = vi.fn(), route = vi.fn(), routeInWindow = vi.fn()
    const host = makeHost({ transcribe, route, routeInWindow })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'voice.begin', uploadId: 'speech', ...metadata })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end' })
      await vi.waitFor(() => expect(port.types()).toContain('voice.error'))
      expect(transcribe).not.toHaveBeenCalled(); expect(host.sendTurn).not.toHaveBeenCalled()
      expect(route).not.toHaveBeenCalled(); expect(routeInWindow).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })

  it('discard during transcription releases its field and ignores the late words', async () => {
    let complete!: (s: string) => void
    const transcribe = vi.fn(() => new Promise<Transcription>(resolve => { complete = (text) => resolve(transcription(text)) }))
    const form = vi.fn(async (c: import('./windowForm.js').FormCommand) => ({ ok: true, active: true, canQuery: true, queryId: c.queryId }))
    const host = makeHost({ form, transcribe })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'voice.begin', formId: 'form-one', formRevision: 2, uploadId: 'speech' })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end' })
      await vi.waitFor(() => expect(transcribe).toHaveBeenCalled())
      port.say({ t: 'voice.abort', uploadId: 'speech' }); await settle()
      complete('Codex'); await settle()
      expect(form.mock.calls.map(([c]) => c.op)).toEqual(['query.begin', 'query.cancel'])
      expect(host.sendTurn).not.toHaveBeenCalled(); expect(port.types()).not.toContain('voice.form')
    } finally { await session.stop() }
  })

  it.each(['cancelled', 'abandoned', 'sent'] as const)('ignores a discarded home route that later replies %s', async (outcome) => {
    let complete!: (value: { t: 'cancelled' } | { t: 'abandoned' } | { t: 'sent'; agentId: string }) => void
    const routeInWindow = vi.fn(() => new Promise<{ t: 'cancelled' } | { t: 'abandoned' } | { t: 'sent'; agentId: string }>((resolve) => { complete = resolve }))
    const host = makeHost({ routeInWindow })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'voice.begin', uploadId: 'old' })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end' })
      await vi.waitFor(() => expect(routeInWindow).toHaveBeenCalled())
      port.say({ t: 'voice.abort', uploadId: 'old' })
      port.say({ t: 'voice.begin', uploadId: 'new', agentId: 'a1' })
      for (const frame of heardClip()) port.pcm(frame)
      // This can arrive after the replacement starts: it still belongs to the old turn.
      port.say({ t: 'voice.abort', uploadId: 'old' })
      complete(outcome === 'sent' ? { t: 'sent', agentId: 'a2' } : { t: outcome })
      await settle()
      expect(port.sent.filter((m) => String(m.t).startsWith('voice.'))).toEqual([])
      port.say({ t: 'voice.end' })
      await vi.waitFor(() => expect(host.sendTurn).toHaveBeenCalledWith('a1', 'fix the login screen', undefined, TELL))
      expect(host.sendTurn).toHaveBeenCalledTimes(1)
      expect(port.sent.filter((m) => String(m.t).startsWith('voice.'))).toEqual([
        expect.objectContaining({ t: 'voice.transcript', uploadId: 'new', agentId: 'a1' }),
      ])
    } finally { await session.stop() }
  })

  it('does not route or submit a recording discarded during transcription', async () => {
    let complete!: (text: string) => void
    const transcribe = vi.fn(() => new Promise<Transcription>((resolve) => { complete = (text) => resolve(transcription(text)) }))
    const routeInWindow = vi.fn()
    const host = makeHost({ transcribe, routeInWindow })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'voice.begin', uploadId: 'discarded' })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end' })
      await vi.waitFor(() => expect(transcribe).toHaveBeenCalled())
      port.say({ t: 'voice.abort', uploadId: 'discarded' })
      complete('discard this instruction')
      await settle()
      expect(routeInWindow).not.toHaveBeenCalled()
      expect(host.sendTurn).not.toHaveBeenCalled()
      expect(port.sent.filter((m) => String(m.t).startsWith('voice.'))).toEqual([])
    } finally { await session.stop() }
  })

  it('tags transcription errors with the recording id', async () => {
    const host = makeHost({ transcribe: async () => { throw new DeviceLine('voice_unavailable') } })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'voice.begin', uploadId: 'failed' })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end' })
      await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'voice.error', uploadId: 'failed', message: 'Voice service unavailable. Try again' }))
    } finally { await session.stop() }
  })

  // One that types the words itself types a message once by it, come twice (cable/hosts/museConsole.ts).
  it('gives spoken words the id of their recording', async () => {
    const host = makeHost()
    const { session, port } = await connect(host)
    try {
      for (const uploadId of ['0a1b', '0a1b', '2c3d']) {
        port.say({ t: 'voice.begin', agentId: 'a1', uploadId })
        for (const frame of heardClip()) port.pcm(frame)
        const before = vi.mocked(host.sendTurn).mock.calls.length
        port.say({ t: 'voice.end', uploadId })
        await vi.waitFor(() => expect(host.sendTurn).toHaveBeenCalledTimes(before + 1))
      }
      expect(vi.mocked(host.sendTurn).mock.calls.map(([, , , tell]) => tell?.message)).toEqual(['0a1b', '0a1b', '2c3d'])
    } finally { await session.stop() }
  })

  it('routes a voice turn that names no agent', async () => {
    const host = makeHost({ appFocus: () => ({ machineId: 'mac-local', agentId: 'a2' }) })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()
    port.sent.length = 0

    port.say({ t: 'voice.begin', lang: 'vi' })
    for (const frame of heardClip()) port.pcm(frame)
    port.say({ t: 'voice.end' })
    await vi.waitFor(() => expect(port.types()).toContain('voice.transcript'))

    // The transcript went to the router's pick, and the dial was told which tile to land on.
    expect(host.sendTurn).toHaveBeenCalledWith('a1', 'fix the login screen', undefined, TELL)
    expect(port.sent.at(-1)).toMatchObject({ t: 'voice.transcript', agentId: 'a1', agentName: 'Fix login screen' })
    await session.stop()
  })

  it('lets the window route a spoken task, and does NOT send it a second time', async () => {
    // The window DELIVERS what its palette picks. Sending here as well is one sentence arriving twice.
    const route = vi.fn()
    const routeInWindow = vi.fn(async () => ({ t: 'sent' as const, agentId: 'a2' }))
    const host = makeHost({ route, routeInWindow })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()
    port.sent.length = 0

    port.say({ t: 'voice.begin', lang: 'en' })
    for (const frame of heardClip()) port.pcm(frame)
    port.say({ t: 'voice.end' })
    await vi.waitFor(() => expect(port.types()).toContain('voice.transcript'))

    expect(routeInWindow).toHaveBeenCalledWith('fix the login screen', undefined)
    expect(host.sendTurn).not.toHaveBeenCalled()
    expect(route).not.toHaveBeenCalled()
    // The dial is still told where the words went, so it lands on that tile and drops the overlay.
    expect(port.sent.at(-1)).toMatchObject({ t: 'voice.transcript', agentId: 'a2', agentName: 'Device firmware voice' })
    await session.stop()
  })

  it('carries the command word to the window, so /goal stays a goal', async () => {
    const routeInWindow = vi.fn(async () => ({ t: 'sent' as const, agentId: 'a1' }))
    const host = makeHost({ routeInWindow })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()

    port.say({ t: 'voice.begin', lang: 'en', cmd: 'goal' })
    for (const frame of heardClip()) port.pcm(frame)
    port.say({ t: 'voice.end' })
    await vi.waitFor(() => expect(routeInWindow).toHaveBeenCalled())

    expect(routeInWindow).toHaveBeenCalledWith('fix the login screen', 'goal')
    await session.stop()
  })

  it('sends nothing when a person closes the palette, and says so', async () => {
    const route = vi.fn()
    const host = makeHost({ route, routeInWindow: async () => ({ t: 'cancelled' as const }) })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()
    port.sent.length = 0

    port.say({ t: 'voice.begin', lang: 'en' })
    for (const frame of heardClip()) port.pcm(frame)
    port.say({ t: 'voice.end' })
    await vi.waitFor(() => expect(port.types()).toContain('voice.error'))

    // Cancelling must not fall through to routing here — that would deliver what the person just refused.
    expect(host.sendTurn).not.toHaveBeenCalled()
    expect(route).not.toHaveBeenCalled()
    await session.stop()
  })

  it('will not race a pick that is still coming when the window goes quiet', async () => {
    const route = vi.fn()
    const host = makeHost({ route, routeInWindow: async () => ({ t: 'abandoned' as const }) })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()
    port.sent.length = 0

    port.say({ t: 'voice.begin', lang: 'en' })
    for (const frame of heardClip()) port.pcm(frame)
    port.say({ t: 'voice.end' })
    await vi.waitFor(() => expect(port.types()).toContain('voice.error'))

    expect(host.sendTurn).not.toHaveBeenCalled()
    expect(route).not.toHaveBeenCalled()
    await session.stop()
  })

  it('routes here when no window is listening', async () => {
    const host = makeHost({ routeInWindow: async () => ({ t: 'unavailable' as const }) })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()

    port.say({ t: 'voice.begin', lang: 'en' })
    for (const frame of heardClip()) port.pcm(frame)
    port.say({ t: 'voice.end' })
    await vi.waitFor(() => expect(host.sendTurn).toHaveBeenCalled())

    // The dial keeps working with the window shut — this is the whole reason the old router stays.
    expect(host.sendTurn).toHaveBeenCalledWith('a1', 'fix the login screen', undefined, TELL)
    await session.stop()
  })

  it('sends a voice turn straight to the agent the dial named', async () => {
    const route = vi.fn()
    const host = makeHost({ route })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()

    port.say({ t: 'voice.begin', agentId: 'a2', lang: 'en' })
    for (const frame of heardClip()) port.pcm(frame)
    port.say({ t: 'voice.end' })
    await vi.waitFor(() => expect(host.sendTurn).toHaveBeenCalled())

    // Naming a tile IS the decision. Asking a router to confirm it is latency spent to reach the same answer.
    expect(route).not.toHaveBeenCalled()
    expect(host.sendTurn).toHaveBeenCalledWith('a2', 'fix the login screen', undefined, TELL)
    await session.stop()
  })

  it('pins ordinary dictation to the pane focused when recording begins, even if the dial is stale', async () => {
    let focused = 'a2'
    let finish!: (text: string) => void
    const transcribe = vi.fn(() => new Promise<Transcription>(resolve => { finish = (text) => resolve(transcription(text)) }))
    const host = makeHost({
      appFocus: () => ({ machineId: 'mac-local', agentId: focused }),
      transcribe,
      route: vi.fn(),
    })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await settle()
      port.say({ t: 'voice.begin', agentId: 'a1', uploadId: 'focused-pane' })
      for (const frame of heardClip()) port.pcm(frame)
      // Focus can change during capture and during the asynchronous transcription.
      focused = 'a1'
      port.say({ t: 'voice.end', uploadId: 'focused-pane' })
      await vi.waitFor(() => expect(transcribe).toHaveBeenCalledOnce())
      finish('one two three four five')
      await vi.waitFor(() => expect(host.sendTurn).toHaveBeenCalledOnce())
      expect(host.sendTurn).toHaveBeenCalledWith('a2', 'one two three four five', undefined, TELL)
      expect(host.route).not.toHaveBeenCalled()
      expect(port.sent).toContainEqual(expect.objectContaining({ t: 'voice.transcript', agentId: 'a2' }))
    } finally { await session.stop() }
  })

  it('restores the focused pane when a dial attaches after the window selected it', async () => {
    const host = makeHost({ appFocus: () => ({ machineId: 'mac-local', agentId: 'a2' }) })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'focus', agentId: 'a2' }))
      expect(port.types().indexOf('agents.end')).toBeLessThan(port.types().indexOf('focus'))
    } finally { await session.stop() }
  })

  it('transcribes at the rate the dial states, not a guess', async () => {
    // 8 kHz described as 16 kHz is not slightly-off speech: the container lies about itself and the
    // transcriber answers with an empty string.
    let sawRate = 0
    const host = makeHost({
      transcribe: async (_pcm, rate) => { sawRate = rate; return transcription('xin chào') },
    })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()
    port.say({ t: 'voice.begin', lang: 'vi', sr: 8000 })
    for (const frame of heardClip()) port.pcm(frame)
    port.say({ t: 'voice.end' })
    await vi.waitFor(() => expect(sawRate).toBe(8000))
    await session.stop()
  })

  // OPENHARNES-18: Diego's dial got "Didn't catch that" on every turn spoken while it followed a hidden built-in
  // harness, and on none spoken while it followed an ordinary pane. The window follows a hidden built-in, the dial has
  // no tile for it, drops the focus and goes on naming its own tile. None of that may reach the transcriber.
  it('hands the transcriber the same audio whether the window is on a hidden built-in or on an ordinary agent', async () => {
    const HIDDEN = '476fed00-hidden'
    // 400 ms, so the dial's voice gate hears it: a shorter clip it does not hear is never transcribed.
    const speech = Buffer.alloc(12_800)
    for (let i = 0; i < speech.length / 2; i++) speech.writeInt16LE(Math.round(8000 * Math.sin(i / 3)), i * 2)
    const heard = async (focused: string, dialTile: string) => {
      const calls: Array<{ pcm: Buffer; rate: number; lang: string }> = []
      const host = makeHost({
        appFocus: () => ({ machineId: 'mac-local', agentId: focused }),
        knows: (id) => id !== HIDDEN,
        transcribe: async (pcm, rate, lang) => { calls.push({ pcm, rate, lang }); return transcription('what is on my plate') },
        route: vi.fn(),
      })
      const { session, port } = await connect(host)
      try {
        port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
        await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'focus', agentId: focused }))
        port.say({ t: 'voice.begin', agentId: dialTile, lang: 'en', sr: 16000, uploadId: 'u1' })
        port.pcm(speech.subarray(0, 6_400))
        port.pcm(speech.subarray(6_400))
        port.say({ t: 'voice.end', uploadId: 'u1' })
        await vi.waitFor(() => expect(host.sendTurn).toHaveBeenCalledWith(focused, 'what is on my plate', undefined, TELL))
        return calls
      } finally { await session.stop() }
    }
    const hidden = await heard(HIDDEN, 'a1')
    const ordinary = await heard('a2', 'a2')
    expect(hidden).toHaveLength(1)
    expect(hidden).toEqual(ordinary)
    expect(hidden[0].pcm.equals(speech)).toBe(true)
  })

  // A Pro (a Talk pick, an agent's room) and a Max name the agent on their own screen, which need not be the one the
  // window focuses, so its voice goes to that agent (#4962): the window's tab is on a2 throughout.
  describe('a board that names its agent', () => {
    async function board(hello: Record<string, unknown>, over: Partial<CableHost> = {}) {
      const host = makeHost({ appFocus: () => ({ machineId: 'mac-local', agentId: 'a2' }), route: vi.fn(), ...over })
      const { session, port } = await connect(host)
      onTestFinished(() => session.stop())
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', ...hello })
      await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
      let turns = 0
      const say = async (agentId: string, end: Record<string, unknown> = { t: 'voice.end' }) => {
        const uploadId = `v${++turns}`
        port.say({ t: 'voice.begin', agentId, uploadId })
        for (const frame of heardClip()) port.pcm(frame)
        port.say({ uploadId, ...end })
        await vi.waitFor(() => expect(port.sent).toContainEqual(expect.objectContaining({ uploadId })))
        return port.sent.find((m) => m.uploadId === uploadId)!
      }
      return { host, say }
    }

    const named = async (hello: Record<string, unknown>) => {
      const { host, say } = await board(hello)
      expect(await say('a1')).toMatchObject({ t: 'voice.transcript', agentId: 'a1', agentName: 'Fix login screen' })
      expect(host.sendTurn).toHaveBeenCalledOnce()
      expect(host.sendTurn).toHaveBeenCalledWith('a1', 'fix the login screen', undefined, TELL)
    }

    it("a Pro's voice goes to the agent it names, not the window's focused one", () => named({ ...PRO, needs: 'v1' }))

    it("a Max's voice goes to the agent it names", () => named({ board: 'max', swarms: 'members-v1' }))

    // The tap on its tile that begins the note (LIVE, on a Pro with Chief): the window went on showing whatever stood there.
    it('the agent they touch comes up in the window too, as the note to it begins', async () => {
      const { host, say } = await board({ ...PRO, needs: 'v1' })
      await say('a1')
      expect(vi.mocked(host.focus).mock.calls).toEqual([['a1']])
    })

    it("a round dial's voice moves no window: it goes to the one in front", async () => {
      const { host, say } = await board({})
      await say('a1')
      expect(host.focus).not.toHaveBeenCalled()
    })

    it("a Pro's voice to an agent outside its ring goes to that agent", async () => {
      const { host, say } = await board({ ...PRO, needs: 'v1' })
      // An agent the registry knows, on no tile of the ring.
      expect(await say('r7')).toMatchObject({ t: 'voice.transcript', agentId: 'r7' })
      expect(host.sendTurn).toHaveBeenCalledWith('r7', 'fix the login screen', undefined, TELL)
    })

    it('one to an agent not in the registry is refused as today', async () => {
      const { say } = await board({ ...PRO, needs: 'v1' }, {
        sendTurn: vi.fn((id: string) => (id === 'gone' ? { ok: false as const, machine: '', reason: 'unknown agent' } : undefined)),
      })
      expect(await say('gone')).toEqual({ t: 'voice.error', uploadId: 'v1',
        message: 'Could not reach that harness. Check its connection and try again.' })
    })

    it('one to an agent outside the ring that takes no voice is refused when it begins', async () => {
      // An Orca agent off the ring, that takes no voice: refused at voice.begin.
      const { say } = await board({ ...PRO, needs: 'v1' },
        { capsOf: (id) => (id === 'o1' ? 's' : undefined), hostOf: (id) => (id === 'o1' ? 'orca' : undefined) })
      expect(await say('o1')).toMatchObject({ t: 'voice.error', message: 'This agent is in Orca. Type your reply in Orca.' })
    })
  })

  it('logs one line per voice turn: agent, command, language, rate, level, the gate, speech, voice, floor, gain, whether it was sent and transcript length, never the words', async () => {
    const lines: string[] = []
    let answer = 'fix the login screen'
    const host = makeHost({ log: (line) => lines.push(line), transcribe: async () => transcription(answer) })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await settle()
      // 400 ms: past the dial's voice gate, so heard; 8 of its 6400 samples at full scale.
      const loud = Buffer.alloc(12_800)
      for (let i = 0; i < loud.length / 2; i++) loud.writeInt16LE(i % 800 === 0 ? 32767 : i % 2 ? -1000 : 1000, i * 2)
      port.say({ t: 'voice.begin', agentId: 'a2', cmd: 'goal', lang: 'vi', sr: 16000, uploadId: 'loud' })
      // Two frames: a cable frame holds at most 8 KB.
      port.pcm(loud.subarray(0, 6_400)); port.pcm(loud.subarray(6_400))
      port.say({ t: 'voice.end', uploadId: 'loud' })
      await vi.waitFor(() => expect(host.sendTurn).toHaveBeenCalled())
      expect(lines).toContain('cable: voice turn agent=a2 cmd=goal lang=vi sr=16000 peak=32767 rms=1530 clip=1.25 heard=1 speech=1 voice=2113 floor=1059 gain=0 sent=1 transcript=20')

      // The failure Diego saw: silence in, nothing out. The line is what tells the two apart on his dial. A second, so it
      // is sent and the transcriber answers it: a shorter one the gate heard nothing in is not sent (sent=0, below).
      answer = ''
      port.say({ t: 'voice.begin', lang: 'en', sr: 16000, uploadId: 'quiet' })
      for (let at = 0; at < 32_000; at += 8_000) port.pcm(Buffer.alloc(8_000))
      port.say({ t: 'voice.end', uploadId: 'quiet' })
      await vi.waitFor(() => expect(port.sent).toContainEqual(expect.objectContaining({ t: 'voice.error', uploadId: 'quiet' })))
      expect(lines).toContain('cable: voice turn agent=none cmd=none lang=en sr=16000 peak=0 rms=0 clip=0 heard=0 speech=0 voice=0 floor=0 gain=0 sent=1 transcript=0')
      expect(lines.filter((l) => l.startsWith('cable: voice turn '))).toHaveLength(2)
      expect(lines.join('\n')).not.toContain('login')
    } finally { await session.stop() }
  })

  it('a sent voice says how long it was, and its language only when the dial said one', async () => {
    const voiceEnded = vi.fn()
    const host = makeHost({ transcribe: vi.fn(async () => transcription('ship it now')), voiceEnded })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await settle()
      const clip = heardClip(), bytes = clip.reduce((n, frame) => n + frame.length, 0)
      for (const [uploadId, lang] of [['one', { lang: 'vi' }], ['two', {}]] as const) {
        port.say({ t: 'voice.begin', agentId: 'a1', ...lang, sr: 16000, uploadId })
        for (const frame of clip) port.pcm(frame)
        port.say({ t: 'voice.end', uploadId })
        await vi.waitFor(() => expect(port.sent.some((m) => m.t === 'voice.transcript' && m.uploadId === uploadId)).toBe(true))
      }
      const [[one], [two]] = voiceEnded.mock.calls as Array<[Record<string, unknown>]>
      expect(one).toMatchObject({ outcome: 'sent', seconds: bytes / 32_000, lang: 'vi' })
      expect(two).toMatchObject({ outcome: 'sent', seconds: bytes / 32_000 })
      expect(two).not.toHaveProperty('lang')
    } finally { await session.stop() }
  })

  it('sends no recording under a second with no speech in it, and answers it as an empty transcript', async () => {
    const lines: string[] = []
    const transcribe = vi.fn(async () => transcription('thank you'))
    const voiceEnded = vi.fn()
    const host = makeHost({ log: (line) => lines.push(line), transcribe, voiceEnded })
    const { session, port } = await connect(host)
    /** One recording to a1, in frames of at most 8 KB, and the dial's answer to it. */
    const record = (uploadId: string, pcm: Buffer) => {
      port.say({ t: 'voice.begin', agentId: 'a1', lang: 'en', sr: 16000, uploadId })
      for (let at = 0; at < pcm.length; at += 8_000) port.pcm(pcm.subarray(at, at + 8_000))
      port.say({ t: 'voice.end', uploadId })
      return vi.waitFor(() => {
        const answer = port.sent.find((m) => (m.t === 'voice.transcript' || m.t === 'voice.error') && m.uploadId === uploadId)
        expect(answer).toBeDefined()
        return answer!
      })
    }
    const sent = () => lines.filter((l) => l.startsWith('cable: voice turn ')).map((l) => / sent=(\d) /.exec(l)?.[1])
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await settle()

      // A sample under a second of silence: a press with nothing said.
      expect(await record('quiet', Buffer.alloc(31_998))).toEqual({ t: 'voice.error', message: "Didn't catch that", uploadId: 'quiet' })
      expect(transcribe).not.toHaveBeenCalled()
      expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'too_short', agentId: 'a1' }]])
      expect(sent()).toEqual(['0'])

      // 0.8 s the gate hears (every sample 1799, over its 600): sent.
      expect(await record('heard', Buffer.alloc(25_600, 7))).toMatchObject({ t: 'voice.transcript', agentId: 'a1' })
      expect(transcribe).toHaveBeenCalledTimes(1)
      // 1.2 s of silence: long enough to be sent.
      expect(await record('long', Buffer.alloc(38_400))).toMatchObject({ t: 'voice.transcript', agentId: 'a1' })
      expect(transcribe).toHaveBeenCalledTimes(2)
      expect(sent()).toEqual(['0', '1', '1'])
    } finally { await session.stop() }
  })

  // #5173: Diego's 6 s Vietnamese Reply on the Pro, heard by the gate and raised by #4606 (gain=4), came back with no
  // words, and the dial said "Didn't catch that".
  describe('an empty transcript of a recording the gate heard', () => {
    /** 1.5 s: 0.5 s of room, then 1 s of quiet voice the gate hears (±1000, over its 600) and #4606 raises (under 2000). */
    const quietVoice = () => {
      const pcm = Buffer.alloc(48_000)
      for (let i = 0; i < 24_000; i++) pcm.writeInt16LE((i < 8_000 ? 100 : 1000) * (i % 2 ? -1 : 1), i * 2)
      return pcm
    }
    /** 1.5 s of a voice loud enough (±3000) that #4606 leaves it as it came. */
    const loudVoice = () => {
      const pcm = Buffer.alloc(48_000)
      for (let i = 0; i < 24_000; i++) pcm.writeInt16LE(3000 * (i % 2 ? -1 : 1), i * 2)
      return pcm
    }
    /** One recording to a1, answered in turn by `answers` (then nothing), each offering a fallback when `offered`: what
     *  the dial was told, what the transcriber was handed, and what it was asked. */
    async function speak(answers: string[], pcm: Buffer = quietVoice(), offered = false) {
      const lines: string[] = []
      const handed: Buffer[] = []
      const asked: unknown[] = []
      const transcribe = vi.fn(async (audio: Buffer, _rate: number, _lang: string, _signal?: AbortSignal, options?: unknown) => {
        handed.push(Buffer.from(audio)); asked.push(options)
        return transcription(answers.shift() ?? '', offered)
      })
      const host = makeHost({ log: (line) => lines.push(line), transcribe, voiceEnded: vi.fn() })
      const { session, port } = await connect(host)
      onTestFinished(() => session.stop())
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await settle()
      port.say({ t: 'voice.begin', agentId: 'a1', lang: 'vi', sr: 16000, uploadId: 'reply' })
      for (let at = 0; at < pcm.length; at += 8_000) port.pcm(pcm.subarray(at, at + 8_000))
      port.say({ t: 'voice.end', uploadId: 'reply' })
      await vi.waitFor(() => expect(port.sent.some((m) => m.uploadId === 'reply')).toBe(true))
      for (let i = 0; i < 5; i++) await settle()
      return { told: port.sent.filter((m) => m.uploadId === 'reply'), host, pcm, handed, asked, lines, transcribe }
    }

    it('is transcribed once more, and the words it gives go to the agent once', async () => {
      const { told, host, transcribe, asked, lines } = await speak(['', 'xin chào'])
      expect(told).toEqual([expect.objectContaining({ t: 'voice.transcript', text: 'xin chào', agentId: 'a1' })])
      expect(host.sendTurn).toHaveBeenCalledTimes(1)
      expect(host.sendTurn).toHaveBeenCalledWith('a1', 'xin chào', undefined, TELL)
      expect(transcribe).toHaveBeenCalledTimes(2)
      expect(asked[1]).toBeUndefined()
      expect(lines).toContain('cable: voice retry · transcript=8')
      expect(lines.join('\n')).not.toContain('xin')
    })

    // #5574: Deepgram gave Diego's Vietnamese nothing; the backend's answer says a fallback serves the language.
    it('with a fallback offered, a recording that went up as it came is transcribed once more by the fallback, and its words go to the agent', async () => {
      const { told, host, transcribe, handed, asked, pcm, lines } = await speak(['', 'xin chào'], loudVoice(), true)
      expect(told).toEqual([expect.objectContaining({ t: 'voice.transcript', text: 'xin chào', agentId: 'a1' })])
      expect(transcribe).toHaveBeenCalledTimes(2)
      expect(asked[1]).toEqual({ fallback: true })
      expect(handed[1]!.equals(pcm)).toBe(true)
      expect(host.sendTurn).toHaveBeenCalledTimes(1)
      expect(host.sendTurn).toHaveBeenCalledWith('a1', 'xin chào', undefined, TELL)
      expect(lines).toContain('cable: voice retry · transcript=8')
      expect(lines.join('\n')).not.toContain('xin')
    })

    it('with a fallback offered, a raised recording asks for it, sent unraised', async () => {
      const { handed, asked, pcm } = await speak(['', 'xin chào'], quietVoice(), true)
      expect(handed[0]!.equals(pcm)).toBe(false)
      expect(handed[1]!.equals(pcm)).toBe(true)
      expect(asked[1]).toEqual({ fallback: true })
    })

    it('with a fallback offered, a recording the gate heard nothing in is not sent again', async () => {
      const { told, transcribe, lines } = await speak(['', 'xin chào'], Buffer.alloc(38_400), true)
      expect(told).toEqual([{ t: 'voice.error', message: "Didn't catch that", uploadId: 'reply' }])
      expect(transcribe).toHaveBeenCalledOnce()
      expect(lines.filter((l) => l.startsWith('cable: voice retry'))).toEqual([])
    })

    // #6372: words said with pauses never run 320 ms unbroken, so the gate hears none of them.
    describe('speech the gate misses', () => {
      const paused = (rms: number) => spoken('a sentence with pauses', { rms, room: 110 })

      it('with a fallback offered, is transcribed once more, and its words go to the agent once', async () => {
        const { told, host, transcribe, handed, asked, pcm, lines } = await speak(['', 'xin chào'], paused(1000), true)
        expect(lines.find((l) => l.startsWith('cable: voice turn'))).toContain(' heard=0 speech=1 ')
        expect(transcribe).toHaveBeenCalledTimes(2)
        expect(asked[1]).toEqual({ fallback: true })
        expect(handed[1]!.equals(pcm)).toBe(true)
        expect(told).toEqual([expect.objectContaining({ t: 'voice.transcript', text: 'xin chào', agentId: 'a1' })])
        expect(vi.mocked(host.sendTurn).mock.calls).toEqual([['a1', 'xin chào', undefined, TELL]])
      })

      it('says "Didn\'t catch that" once when the second has no words either, counted as speech the gate did not hear', async () => {
        const { told, host, transcribe } = await speak(['', ''], paused(1000), true)
        expect(told).toEqual([{ t: 'voice.error', message: "Didn't catch that", uploadId: 'reply' }])
        expect(transcribe).toHaveBeenCalledTimes(2)
        expect(host.sendTurn).not.toHaveBeenCalled()
        expect(vi.mocked(host.voiceEnded!).mock.calls).toEqual([[{ outcome: 'failed', code: 'speech_no_words', agentId: 'a1' }]])
      })

      it('is not sent again when it went up as it came with no fallback offered: it would be the same request', async () => {
        const { told, transcribe, lines } = await speak(['', 'xin chào'], paused(3300))
        expect(lines.find((l) => l.startsWith('cable: voice turn'))).toMatch(/ heard=0 speech=1 .* gain=0 /)
        expect(told).toEqual([{ t: 'voice.error', message: "Didn't catch that", uploadId: 'reply' }])
        expect(transcribe).toHaveBeenCalledTimes(1)
      })
    })

    it('says "Didn\'t catch that" once when the second has no words either', async () => {
      const { told, host, transcribe, lines } = await speak(['', ''])
      expect(told).toEqual([{ t: 'voice.error', message: "Didn't catch that", uploadId: 'reply' }])
      expect(transcribe).toHaveBeenCalledTimes(2)
      expect(host.sendTurn).not.toHaveBeenCalled()
      expect(lines).toContain('cable: voice retry · transcript=0')
    })

    it('is not transcribed again when the gate heard nothing', async () => {
      // 1.2 s of silence: long enough to be sent, and nothing in it the gate hears.
      const { told, transcribe, lines } = await speak(['', 'xin chào'], Buffer.alloc(38_400))
      expect(told).toEqual([{ t: 'voice.error', message: "Didn't catch that", uploadId: 'reply' }])
      expect(transcribe).toHaveBeenCalledTimes(1)
      expect(lines.filter((l) => l.startsWith('cable: voice retry'))).toEqual([])
    })

    // #5340: the same bytes with the same settings gave the same nothing, 1.1 s later.
    it('is not transcribed again when it went up as the dial recorded it', async () => {
      const { told, transcribe, lines } = await speak(['', 'xin chào'], loudVoice())
      expect(told).toEqual([{ t: 'voice.error', message: "Didn't catch that", uploadId: 'reply' }])
      expect(transcribe).toHaveBeenCalledTimes(1)
      expect(lines.find((l) => l.startsWith('cable: voice turn'))).toContain(' heard=1 ')
      expect(lines.filter((l) => l.startsWith('cable: voice retry'))).toEqual([])
    })

    it('sends the second as the dial recorded it, not raised', async () => {
      const { handed, pcm } = await speak(['', 'xin chào'])
      expect(handed).toHaveLength(2)
      expect(handed[0]!.equals(pcm)).toBe(false)   // the first went up raised
      expect(handed[1]!.equals(pcm)).toBe(true)
    })

    /** Recordings to a1 whose transcripts the test answers by hand, call by call: the signal each was handed. */
    async function byHand() {
      const lines: string[] = []
      const calls: Array<{ signal?: AbortSignal; answer(text: string): void }> = []
      const transcribe = vi.fn((_audio: Buffer, _rate: number, _lang: string, signal?: AbortSignal) =>
        new Promise<Transcription>((resolve) => { calls.push({ signal, answer: (text) => resolve(transcription(text)) }) }))
      const host = makeHost({ log: (line) => lines.push(line), transcribe })
      const { session, port } = await connect(host)
      onTestFinished(() => session.stop())
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await settle()
      const record = (uploadId: string) => {
        const pcm = quietVoice()
        port.say({ t: 'voice.begin', agentId: 'a1', lang: 'vi', sr: 16000, uploadId })
        for (let at = 0; at < pcm.length; at += 8_000) port.pcm(pcm.subarray(at, at + 8_000))
        port.say({ t: 'voice.end', uploadId })
      }
      /** Runs on until `done`, by setImmediate: a test that fakes setTimeout cannot wait on it. */
      const until = async (done: () => boolean) => {
        for (let i = 0; i < 100 && !done(); i++) await new Promise((r) => setImmediate(r))
        expect(done()).toBe(true)
      }
      const told = (uploadId: string) => port.sent.filter((m) => m.uploadId === uploadId)
      /** Lets whatever a late answer would start run, by setImmediate too. */
      const drained = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)) }
      return { host, port, lines, calls, record, until, told, drained }
    }

    // The dial waits 65 s from Done for the answer: the second has until 55 s, so the words it finds still have time to
    // reach their agent and the dial to hear it.
    it('is not sent again once 55 s have gone by since Done', async () => {
      const { host, lines, calls, record, until, told } = await byHand()
      vi.useFakeTimers({ toFake: ['performance'] })
      onTestFinished(() => { vi.useRealTimers() })
      record('reply')
      await until(() => calls.length === 1)
      vi.advanceTimersByTime(55_000)
      calls[0]!.answer('')
      await until(() => told('reply').length === 1)
      expect(told('reply')).toEqual([{ t: 'voice.error', message: "Didn't catch that", uploadId: 'reply' }])
      expect(calls).toHaveLength(1)
      expect(lines.filter((l) => l.startsWith('cable: voice retry'))).toEqual([])
      expect(host.sendTurn).not.toHaveBeenCalled()
    })

    it('is cut at 55 s since Done: no words, and the log says it timed out', async () => {
      const { host, lines, calls, record, until, told, drained } = await byHand()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
      onTestFinished(() => { vi.useRealTimers() })
      record('reply')
      await until(() => calls.length === 1)
      await vi.advanceTimersByTimeAsync(50_000)
      calls[0]!.answer('')
      await until(() => calls.length === 2)
      await vi.advanceTimersByTimeAsync(4_999)
      expect(calls[1]!.signal?.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(calls[1]!.signal?.aborted).toBe(true)
      await until(() => told('reply').length === 1)
      expect(told('reply')).toEqual([{ t: 'voice.error', message: "Didn't catch that", uploadId: 'reply' }])
      expect(lines).toContain('cable: voice retry · timed out')
      calls[1]!.answer('xin chào')
      await drained()
      expect(host.sendTurn).not.toHaveBeenCalled()
      expect(told('reply')).toHaveLength(1)
    })

    it('an abort during the second sends its words nowhere, and the log says it was aborted', async () => {
      const { host, port, lines, calls, record, until, told } = await byHand()
      record('reply')
      await until(() => calls.length === 1)
      calls[0]!.answer('')
      await until(() => calls.length === 2)
      port.say({ t: 'voice.abort', uploadId: 'reply' })
      await until(() => calls[1]!.signal?.aborted === true)
      calls[1]!.answer('xin chào')
      for (let i = 0; i < 5; i++) await settle()
      expect(host.sendTurn).not.toHaveBeenCalled()
      expect(told('reply')).toEqual([])
      expect(lines).toContain('cable: voice retry · aborted')
    })

    it('a newer voice during the second takes over: its words go nowhere, and the newer one is answered', async () => {
      const { host, port, calls, record, until, told } = await byHand()
      record('reply')
      await until(() => calls.length === 1)
      calls[0]!.answer('')
      await until(() => calls.length === 2)
      record('next')
      await until(() => calls.length === 3)
      expect(calls[1]!.signal?.aborted).toBe(true)
      calls[1]!.answer('xin chào')
      calls[2]!.answer('run the tests')
      await until(() => told('next').length === 1)
      expect(told('next')).toEqual([expect.objectContaining({ t: 'voice.transcript', text: 'run the tests', agentId: 'a1' })])
      expect(told('reply')).toEqual([])
      expect(vi.mocked(host.sendTurn).mock.calls).toEqual([['a1', 'run the tests', undefined, TELL]])
    })
  })

  it('logs a routed voice turn by the pick and its confidence, never the words or the router\'s reason', async () => {
    const lines: string[] = []
    const host = makeHost({
      log: (line) => lines.push(line),
      transcribe: async () => transcription('SECRET-TRANSCRIPT fix the login bug'),
      route: async () => ({ agentId: 'a1', confidence: 0.87, reason: 'SECRET-REASON the user wants the login bug fixed' }),
    })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await settle()
      port.say({ t: 'voice.begin', lang: 'en', sr: 16000 })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end' })
      await vi.waitFor(() => expect(host.sendTurn).toHaveBeenCalled())
      expect(lines).toContain('cable: routed → a1 (confidence 0.87)')
      expect(lines.join('\n')).not.toContain('SECRET')
    } finally { await session.stop() }
  })

  it('says so rather than guessing when transcription fails', async () => {
    const host = makeHost({
      transcribe: async () => {
        throw new Error('Voice needs CABLE_STT_API_KEY')
      },
    })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()
    port.say({ t: 'voice.begin', lang: 'en' })
    for (const frame of heardClip()) port.pcm(frame)
    port.say({ t: 'voice.end' })
    await vi.waitFor(() => expect(port.types()).toContain('voice.error'))

    // Not this daemon's own line, so its words stay off the glass (#5352).
    expect(port.sent.at(-1)).toMatchObject({ t: 'voice.error', message: 'Voice failed. Try again.' })
    expect(host.sendTurn).not.toHaveBeenCalled()
    await session.stop()
  })

  it('corrects a list it sent before the registry was ready', async () => {
    // THE BUG THIS EXISTS FOR: a daemon that has just restarted answers `hello` before its registry has
    // finished loading, so the honest answer at that instant is "no agents" — and under a rule that only
    // speaks when something changed, that one answer stood forever. The dial removed every tile and sat
    // empty while the daemon knew about two.
    let agents: CableAgent[] = []
    const { session, port } = await connect(makeHost({ listAgents: async () => agents }))
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    expect(port.sent.filter((m) => m.t === 'agent')).toHaveLength(0)

    port.sent.length = 0
    agents = AGENTS                                    // the registry finishes loading
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'), { timeout: 3000 })
    expect(port.sent.filter((m) => m.t === 'agent')).toHaveLength(2)
    await session.stop()
  })

  it('stays quiet while the list is unchanged', async () => {
    // The other half of the same rule. A push per tick would re-send the whole board every second and
    // undo the thing that keeps an idle link idle.
    const { session, port } = await connect()
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    port.sent.length = 0
    await new Promise((r) => setTimeout(r, 2500))      // two ticks
    expect(port.types().filter((t) => t.startsWith('agents'))).toEqual([])
    await session.stop()
  })

  it('sends the account-wide count and the tab beside the list, not the rows behind them', async () => {
    // The dial draws one number on the overview; the seventy rows behind it stay here. And `tab` is what
    // tells a shut window from an empty tab when both send zero agents.
    const { session, port } = await connect(makeHost({ agentTotal: () => 71, activeSwarm: () => 'tab-9' }))
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await session.pushAgents()

    expect(port.sent.filter((m) => m.t === 'agents.end').at(-1)).toMatchObject({ total: 71, tab: 'tab-9' })
    expect(port.sent.filter((m) => m.t === 'agents.end').at(-1)).not.toHaveProperty('ring')
    await session.stop()
  })

  it('pushes the same zero rows again when the window shuts, and not when only the tab changes', async () => {
    // Empty tab → shut app is a change the dial draws ("Nothing on this tab" → "Run OpenHarness"); empty
    // tab A → empty tab B is not — the `swarms` frame carries the tab's name — and pushing on it made
    // every tab switch cost two list pushes.
    let tab = 'a'
    const { session, port } = await connect(makeHost({ listAgents: async () => [], activeSwarm: () => tab }))
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    port.sent.length = 0

    tab = 'b'
    await session.syncAgents()
    expect(port.types().filter((t) => t === 'agents.end')).toEqual([])
    tab = ''
    await session.syncAgents()
    expect(port.sent.filter((m) => m.t === 'agents.end').at(-1)).toMatchObject({ tab: '' })
    await session.stop()
  })

  it('keeps streamed pane rows and their workspace metadata in the same snapshot', async () => {
    let tab = 'old-tab', total = 2
    const { session, port } = await connect(makeHost({ activeSwarm: () => tab, agentTotal: () => total }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      port.sent.length = 0
      const write = port.write.bind(port)
      port.write = async bytes => {
        await write(bytes)
        if (port.sent.at(-1)?.t === 'agent') { tab = 'new-tab'; total = 99 }
      }
      await session.syncAgents(true)
      expect(port.sent.find(m => m.t === 'agents.end')).toMatchObject({ tab: 'old-tab', total: 2 })
      expect(port.sent.filter(m => m.t === 'agent').map(m => m.id)).toEqual(['a1', 'a2'])
    } finally { await session.stop() }
  })

  it.each(['agents.refresh', 'agents.list'])('acknowledges an empty-workspace refresh via %s', async command => {
    let tab = 'empty-a'
    const { session, port } = await connect(makeHost({ activeSwarm: () => tab, listAgents: async () => [] }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      port.sent.length = 0
      tab = 'empty-b'; await session.syncAgents()
      expect(port.sent).toEqual([]) // Unchanged rows are normally deduplicated.
      port.say({ t: command })
      await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
      if (command === 'agents.refresh') expect(port.types()).toEqual(['agents.begin', 'agents.end'])
      else expect(port.types()).toContain('swarms') // Legacy full state push is still a valid receipt.
      expect(port.sent.find(m => m.t === 'agents.end')).toMatchObject({ total: 2, tab: 'empty-b' })
      expect(port.types()).not.toContain('voice.transcript')
    } finally { await session.stop() }
  })

  it('forks on the dial\'s agent.fork and toasts only a refusal', async () => {
    const forkAgent = vi.fn(async (id: string) => id === 'a1'
      ? { ok: true as const, agentId: 'a1-fork' }
      : { ok: false as const, error: 'AGENT_BUSY', detail: 'Wait for it to finish, then fork.' })
    const { session, port } = await connect(makeHost({ forkAgent }))
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    port.sent.length = 0

    port.say({ t: 'agent.fork', agentId: 'a1' })
    await vi.waitFor(() => expect(forkAgent).toHaveBeenCalledWith('a1'))
    await new Promise((r) => setTimeout(r, 20))
    // The window is told through the host (`opened`); the dial hears nothing on success.
    expect(port.types().filter((t) => t === 'toast')).toEqual([])

    port.say({ t: 'agent.fork', agentId: 'a2' })
    // a2's name has 21 characters: cut to 11 and "…" (#5364).
    await vi.waitFor(() => expect(port.sent.find((m) => m.t === 'toast')).toMatchObject({ text: 'Fork after Device firm…\'s turn.' }))
    await session.stop()
  })

  // #6412: a refused change was a line in the daemon's log, and the dial showed nothing.
  it.each([
    [undefined, []],
    ['BUSY', ['Not changed: Fix login s… is busy.']],
    ['CONFIRM_TIMEOUT', ['Could not change it.']],
    ['words of another computer', ['Could not change it.']],
  ])('a model change on the dial shows a toast only when refused (%s)', async (error, lines) => {
    const log = vi.fn()
    const updateAgent = vi.fn(async () => error ? { ok: false as const, error } : { ok: true as const })
    const { session, port } = await connect(makeHost({ updateAgent, log }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
      port.say({ t: 'agent.update', agentId: 'a1', model: 'opus', effort: 'high' })
      await vi.waitFor(() => expect(updateAgent).toHaveBeenCalledWith('a1', 'opus', 'high'))
      await vi.waitFor(() => expect(port.sent.filter((m) => m.t === 'toast').map((m) => m.text)).toEqual(lines))
      expect(log.mock.calls.flat().join('\n')).not.toContain('words of another computer')
    } finally { await session.stop() }
  })

  it('a model change whose way to the agent broke is said too', async () => {
    const { session, port } = await connect(makeHost({ updateAgent: async () => { throw new Error('not connected to the core') } }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
      port.say({ t: 'agent.update', agentId: 'a1', model: 'opus' })
      await vi.waitFor(() => expect(port.sent.filter((m) => m.t === 'toast').map((m) => m.text)).toEqual(['Could not change it.']))
    } finally { await session.stop() }
  })

  describe('the Fork toast shows only known lines (#5352)', () => {
    const OUTSIDE = 'PROVIDER-WORDS-5352 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/stt/handler.js:42:13)\n'.repeat(30).slice(0, 2000)

    // The P1 table (#5364): a line by the refusal's code, never its detail; the log keeps the code alone.
    it.each([
      ['AGENT_BUSY', 'Fork after Fix login s…\'s turn.'],
      ['AGENT_NOT_FOUND', 'That agent is gone.'],
      // Refusals a second try cannot change: the engine, the grid or the computer cannot fork it, a guest's harness is
      // never forked, or its dsh is gone.
      ['FORK_UNSUPPORTED', 'This agent can\'t be forked.'],
      ['FORK_ON_GRID_UNSUPPORTED', 'This agent can\'t be forked.'],
      ['UNSUPPORTED', 'This agent can\'t be forked.'],
      ['UNSUPPORTED_ON_REMOTE', 'This agent can\'t be forked.'],
      ['GUEST_HARNESS', 'This agent can\'t be forked.'],
      ['INVALID_DSH', 'This agent can\'t be forked.'],
      // The rest may pass on a second try: no session until it answers once, a folder whose computer is not answering.
      ['FORK_NO_SESSION', 'Could not fork. Try again.'],
      ['CWD_NOT_FOUND', 'Could not fork. Try again.'],
      ['AGENT_CHANGED', 'Could not fork. Try again.'],
      ['NATIVE_LAUNCH_HELD', 'Could not fork. Try again.'],
      ['FORK_FAILED', 'Could not fork. Try again.'],
    ])('a fork refused %s shows its fixed line, never the refusal\'s words (#5364)', async (code, line) => {
      const lines: string[] = []
      const forkAgent = vi.fn(async () => ({ ok: false as const, error: code, detail: OUTSIDE }))
      const { session, port } = await connect(makeHost({ forkAgent, log: (l) => lines.push(l) }))
      try {
        port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
        await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
        port.say({ t: 'agent.fork', agentId: 'a1' })
        await vi.waitFor(() => expect(port.sent.filter((m) => m.t === 'toast')).toEqual([{ t: 'toast', text: line }]))
        expect(lines).toContain(`cable: fork refused code=${code}`)
        expect(JSON.stringify(port.sent)).not.toContain('PROVIDER-WORDS-5352')
        expect(lines.join('\n')).not.toContain('PROVIDER-WORDS-5352')
      } finally { await session.stop() }
    })

    it('a refusal whose code is outside words logs only its length, and shows the fixed line (#5364)', async () => {
      const lines: string[] = []
      const forkAgent = vi.fn(async () => ({ ok: false as const, error: OUTSIDE }))
      const { session, port } = await connect(makeHost({ forkAgent, log: (l) => lines.push(l) }))
      try {
        port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
        await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
        port.say({ t: 'agent.fork', agentId: 'a1' })
        await vi.waitFor(() => expect(port.sent.filter((m) => m.t === 'toast')).toEqual([{ t: 'toast', text: 'Could not fork. Try again.' }]))
        expect(lines.join('\n')).not.toContain('PROVIDER-WORDS-5352')
        expect(JSON.stringify(port.sent)).not.toContain('PROVIDER-WORDS-5352')
      } finally { await session.stop() }
    })

    it('a busy agent the host cannot name shows the fixed line (#5364)', async () => {
      const forkAgent = vi.fn(async () => ({ ok: false as const, error: 'AGENT_BUSY' }))
      const { session, port } = await connect(makeHost({ forkAgent, describe: () => undefined }))
      try {
        port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
        await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
        port.say({ t: 'agent.fork', agentId: 'a1' })
        await vi.waitFor(() => expect(port.sent.filter((m) => m.t === 'toast')).toEqual([{ t: 'toast', text: 'Could not fork. Try again.' }]))
      } finally { await session.stop() }
    })

    it('toast takes a typed line, never free text (checked by npm run typecheck)', () => {
      const typeOnly = (session: CableSession) => {
        // @ts-expect-error free text is no toast line
        void session.toast(OUTSIDE)
      }
      expect(typeOnly).toBeTypeOf('function')
    })

    it('a fork refused with no words of its own shows the fixed line, never its code (#5352)', async () => {
      const forkAgent = vi.fn(async () => ({ ok: false as const, error: 'FORK_FAILED' }))
      const { session, port } = await connect(makeHost({ forkAgent }))
      try {
        port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
        await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
        port.say({ t: 'agent.fork', agentId: 'a1' })
        await vi.waitFor(() => expect(port.sent.find((m) => m.t === 'toast')).toMatchObject({ text: 'Could not fork. Try again.' }))
        expect(JSON.stringify(port.sent)).not.toContain('FORK_FAILED')
      } finally { await session.stop() }
    })

    it('a fork that throws shows the fixed line; the log keeps its kind (#5352)', async () => {
      const lines: string[] = []
      const forkAgent = vi.fn(async () => { throw new Error(OUTSIDE) })
      const { session, port } = await connect(makeHost({ forkAgent, log: (line) => lines.push(line) }))
      try {
        port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
        await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
        port.say({ t: 'agent.fork', agentId: 'a1' })
        await vi.waitFor(() => expect(port.sent.find((m) => m.t === 'toast')).toMatchObject({ text: 'Could not fork. Try again.' }))
        expect(lines).toContain('cable: fork failed kind=Error')
        expect(JSON.stringify(port.sent)).not.toContain('PROVIDER-WORDS-5352')
        expect(lines.join('\n')).not.toContain('PROVIDER-WORDS-5352')
      } finally { await session.stop() }
    })
  })

  it('names the agent on every summary and question, for one the dial does not hold', async () => {
    const { session, port } = await connect(makeHost({}))
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })

    await session.summary('a2', 'recap', 'body')
    await session.question('a1', 'q1', [{ key: 'k' }])
    // An id this daemon never listed: the fields travel empty rather than the frame being withheld.
    await session.summary('ghost', 'recap', 'body')

    expect(port.sent.find((m) => m.t === 'summary' && m.agentId === 'a2'))
      .toMatchObject({ name: 'Device firmware voice', engine: 'codex', machine: '' })
    await vi.waitFor(() =>
      expect(port.sent.find((m) => m.t === 'question')).toEqual(expect.objectContaining({ name: 'Fix login screen', machine: '', id: 'q1' })))
    expect(port.sent.find((m) => m.t === 'summary' && m.agentId === 'ghost')).toMatchObject({ name: '', engine: '' })
    await session.stop()
  })

  it('bounds the name and machine on a summary and a question, so a hostile name cannot push either past the cap', async () => {
    // Several KB each, its JSON wider still: quotes and control characters escape, the rest is multibyte.
    const long = '"\u0001é😀\\'.repeat(800)
    const { session, port } = await connect(makeHost({ describe: () => ({ name: long, engine: 'claude', machine: long }) }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' }); await settle()
      await session.summary('a1', 'recap', 'body')
      await session.question('a1', 'q1', [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }])
      for (const t of ['summary', 'question']) {
        const frame = port.sent.find((m) => m.t === t)
        expect(frame).toBeDefined()
        for (const text of [frame!.name, frame!.machine] as string[]) expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(39)
      }
      expect(port.isOpen).toBe(true)
    } finally { await session.stop() }
  })

  it('marks a summary quiet when the window already has that agent on screen', async () => {
    const { session, port } = await connect(makeHost({}))
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })

    await session.summary('a1', 'recap one', 'body one')
    await session.summary('a2', 'recap two', 'body two', 'list')

    const sent = port.sent.filter((m) => m.t === 'summary' && !m.restore)
    // Absent, not false, on the ordinary path: firmware that predates the flag must keep notifying
    // exactly as it did, and it reads a missing field as false.
    expect(sent.find((m) => m.agentId === 'a1')).not.toHaveProperty('quiet')
    // The recap still travels — the tile draws it either way. Only the beep and the drawer are withheld.
    expect(sent.find((m) => m.agentId === 'a2')).toMatchObject({ quiet: true, recap: 'recap two' })

    // A sub-agent's turn: silent — no beep, no drawer row — and the recap still travels.
    await session.summary('a1', 'recap three', 'body three', 'silent', undefined, true)
    const silent = port.sent.filter((m) => m.t === 'summary' && m.agentId === 'a1').pop()
    expect(silent).toMatchObject({ silent: true, recap: 'recap three' })
    expect(silent).not.toHaveProperty('quiet')
  })

  it('sends the tier, with quiet for list and silent for silent, and neither for alert', async () => {
    const { session, port } = await connect(makeHost({}))
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    for (const tier of ['alert', 'list', 'silent'] as const) await session.summary('a1', `r ${tier}`, 'b', tier)
    const sent = port.sent.filter((m) => m.t === 'summary' && !m.restore)
    expect(sent.map((m) => [m.tier, m.quiet, m.silent])).toEqual([['alert', undefined, undefined], ['list', true, undefined], ['silent', undefined, true]])
  })

  it('redraws a reattached dial with what each agent was last doing', async () => {
    // The summaries were on disk the whole time; a tile with a name and no recap has forgotten the work
    // it belongs to. Newest LAST on the wire so it ends up on top of the tile's stack.
    const host = makeHost({
      recentSummaries: async (id) =>
        id === 'a1' ? [{ recap: 'newest', text: 'b2' }, { recap: 'older', text: 'b1' }] : [],
    })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.types().filter((t) => t === 'summary')).toHaveLength(2))

    const restores = port.sent.filter((m) => m.t === 'summary')
    expect(restores.map((m) => m.recap)).toEqual(['older', 'newest'])
    // Every one is marked history. Without this, plugging the cable in announces every turn that
    // finished while it was unplugged — a beep and a notification each.
    expect(restores.every((m) => m.restore === true)).toBe(true)
    await session.stop()
  })

  it('answers models.list even when the catalog is empty', async () => {
    // The dial BLOCKS on this one message — it cannot draw a picker until the catalog is in hand. Silence
    // strands it on a spinner until its own timeout, which reads as a hang rather than "no choices here".
    const { session, port } = await connect(makeHost({ listModels: async () => [] }))
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()
    port.sent.length = 0
    port.say({ t: 'models.list', agentId: 'a1', mode: 'model' })
    await vi.waitFor(() => expect(port.types()).toContain('models'))
    expect(port.sent.at(-1)).toMatchObject({ t: 'models', agentId: 'a1', items: [] })
    await session.stop()
  })

  // Diego's dial, 2026-11-03: a Kilo agent's 325 models made a 32 KB frame against the 8 KB cap, and the daemon closed the
  // whole USB link over it. Every tap on the picker did it again.
  it('answers a catalog too big for one frame within the cap and keeps the link', async () => {
    const catalog = Array.from({ length: 325 }, (_, i) => `runtime-v1:kilo:openrouter:provider-${String(i).padStart(3, '0')}/a-model-name-long-enough-to-be-about-one-hundred-bytes@high`)
    const { session, port } = await connect(makeHost({ listModels: async () => catalog }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
      port.sent.length = 0
      port.frames.length = 0
      port.say({ t: 'models.list', agentId: 'a1', mode: 'model', selected: catalog[299], request: 7 })
      await vi.waitFor(() => expect(port.types()).toContain('models'))
      const replies = port.sent.filter((m) => m.t === 'models')
      expect(replies).toHaveLength(1)
      const [reply] = replies
      expect(reply.request).toBe(7)
      const items = reply.items as Array<{ id: string }>
      expect(items.length).toBeGreaterThan(1)
      expect(items.length).toBeLessThanOrEqual(48)
      expect(items[0]).toEqual({ id: catalog[299] })
      // The rest in the catalog's order, the selected one not again.
      expect(items.slice(1).map((m) => m.id)).toEqual(catalog.filter((id) => id !== catalog[299]).slice(0, items.length - 1))
      for (const frame of port.frames) expect(frame.length).toBeLessThanOrEqual(8192)
      expect(port.isOpen).toBe(true)
    } finally { await session.stop() }
  })

  it('leaves out a selected id the catalog does not list, and an id too long to fit, and sends the rest', async () => {
    const huge = `runtime-v1:x:${'y'.repeat(9000)}`
    const { session, port } = await connect(makeHost({ listModels: async () => ['m-1', huge, 'm-2'] }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
      port.sent.length = 0
      port.say({ t: 'models.list', agentId: 'a1', selected: 'gone', request: 8 })
      await vi.waitFor(() => expect(port.types()).toContain('models'))
      expect(port.sent.find((m) => m.t === 'models')).toMatchObject({ request: 8, items: [{ id: 'm-1' }, { id: 'm-2' }] })
      expect(port.isOpen).toBe(true)
    } finally { await session.stop() }
  })

  it('drops and logs a frame over the cap, and the link stays up', async () => {
    const lines: string[] = []
    const { session, port } = await connect(makeHost({ log: (l) => lines.push(l) }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
      // A message this side made too big is its own bug, never the port's: nothing a dial asks may close the link over it.
      const send = (session as unknown as { send(m: Record<string, unknown>): Promise<boolean> }).send.bind(session)
      expect(await send({ t: 'oversized', pad: 'x'.repeat(9000) })).toBe(false)
      expect(port.isOpen).toBe(true)
      expect(lines.filter((l) => l.includes('oversized'))).toHaveLength(1)
      expect(lines.some((l) => l.includes('write failed'))).toBe(false)
      port.sent.length = 0
      expect(await send({ t: 'small' })).toBe(true)
      expect(port.types()).toEqual(['small'])
    } finally { await session.stop() }
  })

  it('answers models.list when the provider throws', async () => {
    const { session, port } = await connect(makeHost({ listModels: async () => { throw new Error('no engine') } }))
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()
    port.say({ t: 'models.list', agentId: 'a1' })
    await vi.waitFor(() => expect(port.types()).toContain('models'))
    await session.stop()
  })

  it('echoes bounded model request serials and preserves legacy replies', async () => {
    const { session, port } = await connect(makeHost({ listModels: async () => ['test-model'] }))
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()
    for (const request of [1, 0x7fffffff, undefined, 0, -1, 1.5, 0x80000000, '12', { value: 1 }]) {
      port.sent.length = 0
      port.say({ t: 'models.list', agentId: 'a1', request })
      await vi.waitFor(() => expect(port.types()).toContain('models'))
      const reply = port.sent.find((m) => m.t === 'models')!
      expect(reply).toMatchObject({ agentId: 'a1', items: [{ id: 'test-model' }] })
      if (request === 1 || request === 0x7fffffff) expect(reply.request).toBe(request)
      else expect(reply).not.toHaveProperty('request')
    }
    await session.stop()
  })

  it('names the board a dial greets with, and lives without it', async () => {
    // Two dials ship on one image; the firmware says which it is in `hw`. A firmware from before the
    // field greets without it, and that is not an error — only a shorter line.
    const lines: string[] = []
    const seen: unknown[] = []
    const { session, port } = await connect(makeHost({ log: (l) => lines.push(l), onDialStatus: (s) => seen.push(s) }))
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.0.68', proto: 3, hw: 'cst816s' })
    await vi.waitFor(() => expect(lines.some((l) => l.includes('on fw 0.0.68 proto 3 hw cst816s'))).toBe(true))
    expect(seen).toEqual([{ attached: true, fw: '0.0.68', hw: 'cst816s', mac: 'aa:bb' }])
    port.say({ t: 'hello', product: 'harness', mac: 'cc:dd', fw: '0.0.67', proto: 3 })
    await vi.waitFor(() => expect(lines.some((l) => l.includes('dial cc:dd on fw 0.0.67 proto 3'))).toBe(true))
    expect(seen.at(-1)).toEqual({ attached: true, fw: '0.0.67', mac: 'cc:dd' })
    await session.stop()
  })

  it('files framed device logs instead of losing them', async () => {
    // The dial has ONE USB port, shared by its console and this protocol. While the daemon holds it,
    // these frames are the only copy of that console which exists anywhere — `idf.py monitor` cannot open
    // the port at the same time.
    const log = tmpLog()
    const { session, port } = await connect(makeHost(), log)
    port.logLine('I (1234) cable: link up')
    await vi.waitFor(() => expect(readFileSync(log.currentPath, 'utf8')).toContain('I (1234) cable: link up'))
    // The daemon's side of the story lands in the SAME file, marked as the daemon's.
    expect(readFileSync(log.currentPath, 'utf8')).toMatch(/\[daemon\] open on /)
    await session.stop()
  })

  it('drops audio that arrives outside a turn', async () => {
    // A dial that rebooted mid-capture starts sending PCM again with no `voice.begin` in front of it.
    const host = makeHost()
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()
    port.pcm(Buffer.alloc(3200, 9))
    port.say({ t: 'voice.end' })
    await vi.waitFor(() => expect(port.types()).toContain('voice.error'))
    expect(host.sendTurn).not.toHaveBeenCalled()
    await session.stop()
  })
  // ── the machine wheel ─────────────────────────────────────────────────────────────────────────────

  it('streams the machine list and names the selected one', async () => {
    const { session, port } = await connect()
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.types()).toContain('machines.end'))

    expect(port.sent.find((m) => m.t === 'machine')).toMatchObject({
      t: 'machine', id: 'mac-local', name: 'MacBook Pro', state: 'ready', local: true,
    })
    expect(port.sent.find((m) => m.t === 'machines.end')).toMatchObject({ selected: 'mac-local', source: 'backend' })
    await session.stop()
  })

  it('names the CABLED computer in welcome, not the dial', async () => {
    // Until proto 2 this carried the dial's own MAC as the machine id — a value nothing could ever select.
    const { session, port } = await connect()
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.types()).toContain('welcome'))
    expect(port.sent[0]).toMatchObject({ t: 'welcome', machine: { id: 'mac-local' }, selected: 'mac-local' })
    await session.stop()
  })

  it('says nothing about machines when nothing changed', async () => {
    // The 15s hello cadence and every port reopen would otherwise re-push a list the dial already has —
    // the flap that measured out at 31 session restarts an hour, with the agent list wiped each time.
    const { session, port } = await connect()
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.types()).toContain('machines.end'))
    const before = port.types().filter((t) => t === 'machines.begin').length

    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })   // same dial, same firmware: a keepalive
    await settle()
    expect(port.types().filter((t) => t === 'machines.begin')).toHaveLength(before)
    await session.stop()
  })

  it('acks a select, then pushes THAT machine\'s agents', async () => {
    const other: CableMachine = { id: 'm2', name: 'office-imac', state: 'ready', local: false }
    const remote: CableAgent[] = [{ id: 'r1', name: 'api refactor', engine: 'codex' }]
    let selected = 'mac-local'
    const host = makeHost({
      listMachines: async () => ({ machines: [LOCAL_ROW, other], source: 'backend' as const }),
      selectedMachine: () => selected,
      selectMachine: async (id: string) => { selected = id; return { ok: true as const } },
      listAgents: async () => (selected === 'm2' ? remote : AGENTS),
    })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    port.sent.length = 0

    port.say({ t: 'machine.select', machineId: 'm2' })
    await vi.waitFor(() => expect(port.types()).toContain('machine.selected'))
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    expect(port.sent.filter((m) => m.t === 'agent')).toHaveLength(1)
    expect(port.sent.find((m) => m.t === 'agent')).toMatchObject({ id: 'r1' })
    await session.stop()
  })

  it('re-sends neither the list nor the history when a select changes neither', async () => {
    // The carousel spans every machine: `listAgentsFlat` reads the same agents whichever row wears the ✓,
    // so moving the ✓ changes the machine wheel and nothing else. This used to force both pushes anyway —
    // 55 frames of a list and a history the dial already had, down a cable the `focus` the person just
    // clicked has to share. Measured on the desk: the focus was written in 20 ms and landed 1.7 s later.
    const everywhere: CableAgent[] = [...AGENTS]
    let selected = 'mac-local'
    const host = makeHost({
      listMachines: async () => ({
        machines: [LOCAL_ROW, { id: 'm2', name: 'twin', state: 'ready' as const, local: false }],
        source: 'backend' as const,
      }),
      selectedMachine: () => selected,
      selectMachine: async (id: string) => { selected = id; return { ok: true as const } },
      listAgents: async () => everywhere,
      recentSummaries: async () => [{ recap: 'shipped it', text: 'shipped it' }],
    })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    await vi.waitFor(() => expect(port.types()).toContain('summary'))   // the attach DOES restore
    port.sent.length = 0

    port.say({ t: 'machine.select', machineId: 'm2' })
    await vi.waitFor(() => expect(port.types()).toContain('machine.selected'))
    await settle()

    expect(port.types()).toContain('machines.end')    // the ✓ moved, so the wheel is re-sent
    expect(port.types()).not.toContain('agent')       // the tiles did not
    expect(port.types()).not.toContain('summary')     // nor the history behind them
    await session.stop()
  })

  it('restores a tile that appears after the attach, and only that one', async () => {
    // A remote machine's agents reach the cache seconds after the greeting, so the attach's restore ran
    // before they existed. They must still arrive with their history — without dragging every tile that
    // already has one back down the cable behind them.
    let agents: CableAgent[] = [{ id: 'a1', name: 'one' }]
    const asked: string[] = []
    const { session, port } = await connect(makeHost({
      listAgents: async () => agents,
      recentSummaries: async (agentId: string) => { asked.push(agentId); return [{ recap: 'shipped it', text: '' }] },
    }))
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.types()).toContain('summary'))
    port.sent.length = 0
    asked.length = 0

    agents = [...agents, { id: 'r1', name: 'the remote one' }]   // that machine's list just landed
    await session.syncAgents()
    await vi.waitFor(() => expect(port.types()).toContain('summary'))

    expect(asked).toEqual(['r1'])
    expect(port.sent.filter((m) => m.t === 'summary').map((m) => m.agentId)).toEqual(['r1'])
    await session.stop()
  })

  it('reports a refused select and leaves the selection alone', async () => {
    const host = makeHost({
      selectMachine: async () => ({ ok: false as const, code: 'NEEDS_LINK', message: 'Run harness link import' }),
    })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    port.sent.length = 0

    port.say({ t: 'machine.select', machineId: 'm2' })
    await vi.waitFor(() => expect(port.types()).toContain('machine.error'))
    expect(port.sent.find((m) => m.t === 'machine.error')).toMatchObject({
      machineId: 'm2', code: 'NEEDS_LINK', message: 'Run harness link import',
    })
    expect(port.types()).not.toContain('agents.begin')   // the old machine's tiles stay put
    await session.stop()
  })

  it('answers a select of the machine already selected instead of going quiet', async () => {
    // Silence here strands the dial on its spinner until its own deadline, which reads as a hang.
    const { session, port } = await connect()
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    port.sent.length = 0

    port.say({ t: 'machine.select', machineId: 'mac-local' })
    await vi.waitFor(() => expect(port.types()).toContain('machine.selected'))
    await session.stop()
  })

  /**
   * Diego, 11-02. The dial's picks are not queued: a slow one is still out when the next arrives. Picking the
   * machine the dial is already on took the "already selected" shortcut, so the host never heard of it, the slow pick
   * landed, and `machine.selected` moved the dial's check mark away. On the real host, because the bug is between the two.
   */
  describe('a slow pick left behind', () => {
    async function slowPick() {
      const asked: Array<{ machineId: string; ok: () => void }> = []
      const rows = [{ machineId: 'm2', name: 'office', state: 'ready', authMode: 'remote' }]
      const fleet = {
        list: async () => ({ machines: rows, source: 'backend' as const }),
        recentAsks: async () => [],
        online: async () => {},
        // This computer's own select only announces where the dial is, and is answered at once here: the slow one is the pick.
        select: (machineId: string) => machineId === 'mac-local' ? Promise.resolve() : new Promise<void>((ok) => { asked.push({ machineId, ok }) }),
        release: vi.fn(),
        listAgents: async () => [],
      } as unknown as MachineFleet
      const host = new DaemonCableHost({
        sessions: () => [], displayName: () => '', machineName: () => 'this-mac', machineId: () => 'mac-local', computerId: () => 'abc',
        sendTurn: vi.fn(), stopTurn: vi.fn(), answer: vi.fn(), recent: () => [], recentAsks: () => [], log: vi.fn(),
      }, fleet)
      const { session, port } = await connect(host)
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
      port.sent.length = 0
      const told = (type: string) => port.sent.filter((m) => m.t === type).map((m) => m.machineId)
      return { host, session, port, asked, told }
    }
    /** What the dial is told takes a few sends after a pick settles; let them all out. */
    const drained = async () => { for (let turn = 0; turn < 20; turn++) await settle() }

    it('tells the dial nothing of the slow machine once the person picked the one the dial is on', async () => {
      const { host, session, port, asked, told } = await slowPick()
      port.say({ t: 'machine.select', machineId: 'm2' })
      await vi.waitFor(() => expect(asked.map((a) => a.machineId)).toEqual(['m2']))
      port.say({ t: 'machine.select', machineId: 'mac-local' })
      await vi.waitFor(() => expect(told('machine.selected')).toEqual(['mac-local']))
      asked[0]!.ok()
      await drained()
      expect(told('machine.selected')).toEqual(['mac-local'])
      expect(host.selectedMachine()).toBe('mac-local')
      await session.stop()
    })

    it('follows the app back to the machine the dial is on, which replaces a slow pick the same way', async () => {
      const { host, session, port, asked, told } = await slowPick()
      port.say({ t: 'machine.select', machineId: 'm2' })
      await vi.waitFor(() => expect(asked.map((a) => a.machineId)).toEqual(['m2']))
      await session.followApp('mac-local', 'a1')
      asked[0]!.ok()
      await drained()
      expect(told('machine.selected')).toEqual(['mac-local'])
      expect(host.selectedMachine()).toBe('mac-local')
      await session.stop()
    })

    it('leaves a pick running when the window re-announces the focus it already had', async () => {
      // Desktop re-sends its focus whenever its visible panes change: nobody chose anything (review of #2504).
      const { host, session, port, asked, told } = await slowPick()
      await session.followApp('mac-local', 'a1')
      await drained()
      port.sent.length = 0
      port.say({ t: 'machine.select', machineId: 'm2' })
      await vi.waitFor(() => expect(asked).toHaveLength(1))
      await session.followApp('mac-local', 'a1')
      expect(host.pendingPick!()).toBe('m2')
      asked[0]!.ok()
      await drained()
      expect(told('machine.error')).toEqual([])
      expect(told('machine.selected')).toEqual(['m2'])
      expect(host.selectedMachine()).toBe('m2')
      await session.stop()
    })

    it('leaves a pick running when the window echoes a turn of the dial', async () => {
      const { host, session, port, asked, told } = await slowPick()
      port.say({ t: 'machine.select', machineId: 'm2' })
      await vi.waitFor(() => expect(asked).toHaveLength(1))
      port.say({ t: 'focus', agentId: 'a7' })
      await drained()
      await session.followApp('mac-local', 'a7')
      expect(host.pendingPick!()).toBe('m2')
      asked[0]!.ok()
      await drained()
      expect(told('machine.selected')).toEqual(['m2'])
      await session.stop()
    })

    it('answers the dial when an app follow joins its pick and a newer focus drops the follow\'s answer', async () => {
      // Both reviews of #2504: the dial's wait has only its own pick left to end it, or it says "No response" at 6 s.
      const { host, session, port, asked, told } = await slowPick()
      port.say({ t: 'machine.select', machineId: 'm2' })
      await vi.waitFor(() => expect(asked).toHaveLength(1))
      const follow = session.followApp('m2', 'r1')
      await drained()
      const newer = session.followApp('m2', 'r2')
      await drained()
      expect(asked).toHaveLength(1)
      asked[0]!.ok()
      await Promise.all([follow, newer])
      await drained()
      expect(told('machine.error')).toEqual([])
      expect(told('machine.selected')).toContain('m2')
      expect(host.selectedMachine()).toBe('m2')
      await session.stop()
    })

    it('shows no error when the dial gives up on a slow machine and the person picks it again', async () => {
      // The firmware shows a machine.error for the machine it still waits on, so one here would read as a failure.
      const { host, session, port, asked, told } = await slowPick()
      port.say({ t: 'machine.select', machineId: 'm2' })
      await vi.waitFor(() => expect(asked).toHaveLength(1))
      port.say({ t: 'machine.select', machineId: 'm2' })
      await drained()
      expect(asked).toHaveLength(1)
      asked[0]!.ok()
      await drained()
      expect(told('machine.error')).toEqual([])
      expect(told('machine.selected')).toEqual(['m2', 'm2'])
      expect(host.selectedMachine()).toBe('m2')
      await session.stop()
    })

    it('shows no error when a person goes away and back: the last pick answers for the first', async () => {
      // The dial shows a machine.error for the machine it still waits on, and a false one would clear its wait.
      const { host, session, port, asked, told } = await slowPick()
      port.say({ t: 'machine.select', machineId: 'm2' })
      await vi.waitFor(() => expect(asked).toHaveLength(1))
      port.say({ t: 'machine.select', machineId: 'mac-local' })
      await vi.waitFor(() => expect(told('machine.selected')).toEqual(['mac-local']))
      port.say({ t: 'machine.select', machineId: 'm2' })
      await vi.waitFor(() => expect(asked).toHaveLength(2))
      asked[0]!.ok()
      await drained()
      expect(told('machine.error')).toEqual([])
      expect(told('machine.selected')).toEqual(['mac-local'])
      asked[1]!.ok()
      await drained()
      expect(told('machine.selected')).toEqual(['mac-local', 'm2', 'm2'])
      expect(host.selectedMachine()).toBe('m2')
      await session.stop()
    })

    it('tells a dial its pick was replaced when something else chose another machine', async () => {
      // The dial still waits on its pick here, and only this ends the wait before its own "No response".
      const { session, port, asked, told } = await slowPick()
      port.say({ t: 'machine.select', machineId: 'm2' })
      await vi.waitFor(() => expect(asked).toHaveLength(1))
      await session.followApp('mac-local', 'a1')
      asked[0]!.ok()
      await drained()
      expect(told('machine.error')).toEqual(['m2'])
      await session.stop()
    })
  })

  it('shows one row and says why when there is no lane to anywhere else', async () => {
    const host = makeHost({ listMachines: async () => ({ machines: [LOCAL_ROW], source: 'signed-out' as const }) })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.types()).toContain('machines.end'))
    expect(port.sent.filter((m) => m.t === 'machine')).toHaveLength(1)
    expect(port.sent.find((m) => m.t === 'machines.end')).toMatchObject({ source: 'signed-out' })
    await session.stop()
  })

  it('forwards a question answer verbatim, keyed by the QUESTION keys', async () => {
    // The dial has always sent {agentId, requestId, answers}; this case used to demand {id, optionId} and
    // silently dropped every answer the question screen produced.
    const host = makeHost()
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()

    port.say({ t: 'answer', agentId: 'a1', requestId: 'req-7', answers: { scope: 'wide', mode: 'plan' } })
    await vi.waitFor(() => expect(host.answer).toHaveBeenCalled())
    expect(host.answer).toHaveBeenCalledWith('a1', 'req-7', { scope: 'wide', mode: 'plan' })
    await session.stop()
  })

  it('forwards an answer verbatim to a question that repeats a key or an option', async () => {
    // Two options in the same words are one answer, not two the dial could have meant: refused, they sent the person to
    // the terminal for a question the dial had always answered.
    const host = makeHost()
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    await session.question('a1', 'req-7', [
      { key: 'scope', q: 'Which scope?', options: ['wide', 'wide', 'narrow'] },
      { key: 'scope', q: 'Which scope?', options: ['wide'] },
    ])
    port.say({ t: 'answer', agentId: 'a1', requestId: 'req-7', answers: { scope: 'wide' } })
    await vi.waitFor(() => expect(host.answer).toHaveBeenCalled())
    expect(host.answer).toHaveBeenCalledWith('a1', 'req-7', { scope: 'wide' })
    await session.stop()
  })

  it('fits ten machines with long names into single frames', async () => {
    const many: CableMachine[] = Array.from({ length: 10 }, (_, i) => ({
      id: `machine-${String(i).padStart(30, 'x')}`,
      name: 'x'.repeat(39),
      state: 'ready' as const,
      local: i === 0,
    }))
    const host = makeHost({ listMachines: async () => ({ machines: many, source: 'backend' as const }) })
    const { session, port } = await connect(host)
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(port.sent.filter((m) => m.t === 'machine')).toHaveLength(10))
    for (const frame of port.frames) expect(frame.length).toBeLessThan(8192)
    await session.stop()
  })
  it('never interleaves two streamed pushes', async () => {
    // MEASURED ON HARDWARE, 2026-08-25, first plug-in of the proto-2 firmware: the dial reported EIGHT
    // machines while the daemon's own log said it had sent four, three times.
    //
    // `onMessage` is fired from the decoder and never awaited, so a dial that greets and then asks for
    // both lists has three pushes in flight at once — and each row parks on an await. Unserialised, the
    // wire carried `begin begin begin row×6 end end end`: the dial reset its staging on every begin,
    // accumulated every push's rows, and committed the pile on the first end.
    //
    // THE SLOW PORT IS THE TEST. With a write that resolves synchronously the three pushes run to
    // completion one at a time and this passes with or without the fix — which is exactly what the first
    // version of this test did, and why it proved nothing. A real tty accepts a few hundred bytes at a
    // time; every frame parks.
    class SlowPort implements CablePort {
      readonly path = 'slow'
      isOpen = true
      readonly sent: Array<Record<string, unknown>> = []
      private decoder = new CableDecoder()
      constructor(private readonly onData: (chunk: Buffer) => void) {}
      async write(bytes: Uint8Array): Promise<void> {
        await new Promise((r) => setTimeout(r, 0))
        this.decoder.feed(Buffer.from(bytes), (frame) => {
          if (frame.type === CableType.Json) this.sent.push(JSON.parse(Buffer.from(frame.payload).toString('utf8')))
        })
      }
      async close(): Promise<void> { this.isOpen = false }
      say(msg: Record<string, unknown>): void {
        this.onData(Buffer.from(encodeCableFrame(CableType.Json, Buffer.from(JSON.stringify(msg), 'utf8'))))
      }
    }

    const rows: CableMachine[] = [
      LOCAL_ROW,
      { id: 'm2', name: 'office-imac', state: 'ready', local: false },
    ]
    const host = makeHost({ listMachines: async () => ({ machines: rows, source: 'backend' as const }) })
    let port!: SlowPort
    const session = new CableSession(host, tmpLog(), async (onData) => {
      port = new SlowPort(onData)
      return port
    })
    session.start()
    await vi.waitFor(() => expect(port).toBeTruthy())
    // The session holds the port only once its open returns: a hello before that went unwelcomed.
    await settle()

    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    port.say({ t: 'machines.list' })
    port.say({ t: 'agents.list' })
    // Since #5197 the asks made before the welcome join one send of each list: one machine list and one ring.
    await vi.waitFor(() => {
      expect(port.sent.filter((m) => m.t === 'machines.end')).toHaveLength(1)
      expect(port.sent.filter((m) => m.t === 'agents.end')).toHaveLength(1)
      expect(port.sent.filter((m) => m.t === 'notif.replace').length).toBeGreaterThanOrEqual(1)
    })
    for (let i = 0; i < 5; i++) await settle()
    // Joined, those asks no longer overlap, so two lists of different kinds are asked for at once: only the push chain
    // keeps their streams apart.
    port.say({ t: 'machines.list' })
    port.say({ t: 'agents.refresh' })
    await vi.waitFor(() => {
      expect(port.sent.filter((m) => m.t === 'machines.end')).toHaveLength(2)
      expect(port.sent.filter((m) => m.t === 'agents.end')).toHaveLength(2)
    })
    for (let i = 0; i < 5; i++) await settle()

    // Walk the wire: a `begin` may never open inside another, and each pair must hold the rows of ONE list.
    let open = ''
    let seen = 0
    for (const m of port.sent) {
      if (m.t === 'machines.begin' || m.t === 'agents.begin') {
        expect(open, 'a begin arrived inside another begin').toBe('')
        open = m.t === 'machines.begin' ? 'machine' : 'agent'; seen = 0
      } else if (m.t === 'machine' || m.t === 'agent') {
        expect(open, 'a row arrived outside its own begin/end pair').toBe(m.t); seen++
      } else if (m.t === 'machines.end' || m.t === 'agents.end') {
        expect(open).toBe(m.t === 'machines.end' ? 'machine' : 'agent')
        expect(seen).toBe(open === 'machine' ? rows.length : AGENTS.length); open = ''
      }
    }
    expect(open, 'a begin was never closed').toBe('')
    await session.stop()
  })
  it('tells the host when the dial arrives and when it goes', async () => {
    // The daemon's cloud lane is held on the dial's behalf, so these two are what open and close it. A
    // port that goes silent must look identical to a cable that was pulled — both are "no dial".
    const host = makeHost()
    host.onDialAttached = vi.fn()
    host.onDialGone = vi.fn()
    const { session, port } = await connect(host)

    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(host.onDialAttached).toHaveBeenCalledTimes(1))

    // A keepalive greeting from the same dial is not a new arrival — re-opening the lane on every one
    // would dial the cloud every fifteen seconds for as long as the dial sits there.
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await settle()
    expect(host.onDialAttached).toHaveBeenCalledTimes(1)

    await session.stop()
    expect(host.onDialGone).toHaveBeenCalled()
  })

  /** The agent ids of the first list the dial was pushed. */
  const firstList = (port: LoopbackPort): string[] => {
    const begin = port.types().indexOf('agents.begin')
    const end = port.types().indexOf('agents.end')
    return port.sent.slice(begin, end).filter((m) => m.t === 'agent').map((m) => m.id as string)
  }

  // The Claude app's and the ChatGPT app's rows come from sources the attach starts (devices.ts dialAttached): pushed
  // at once, the greeting's list had none of them, and they showed at the next tick's push, 1-2 s on (the dial eval's C11).
  it('the greeting\'s push waits for what the attach started, so the first list holds what that read', async () => {
    const listed = [...AGENTS]
    let land: (() => void) | undefined
    const { session, port } = await connect(makeHost({
      listAgents: async () => listed,
      agentTotal: () => listed.length,
      onDialAttached: () => new Promise<void>((resolve) => { land = resolve }),
    }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(land).toBeDefined())
      await settle()
      expect(port.types()).not.toContain('agents.begin')
      listed.push({ id: 'app-1', name: 'Fix the build', engine: 'claude' })
      land!()
      await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
      expect(firstList(port)).toEqual(['a1', 'a2', 'app-1'])
    } finally { await session.stop() }
  })

  // A late read is said: the first list without its rows is what the dial eval's C11 measures.
  it('an attach whose reads never end holds the greeting\'s push 500 ms, no longer, and says so', async () => {
    let called!: () => void
    const attached = new Promise<void>((resolve) => { called = resolve })
    const lines: string[] = []
    const { session, port } = await connect(makeHost({
      onDialAttached: () => { called(); return new Promise<void>(() => {}) },
      log: (line) => { lines.push(line) },
    }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await attached
      await vi.advanceTimersByTimeAsync(499)
      expect(port.types()).not.toContain('agents.begin')
      expect(lines.filter((line) => line.startsWith('cable: attach reads'))).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
      expect(firstList(port)).toEqual(['a1', 'a2'])
      expect(lines.filter((line) => line.startsWith('cable: attach reads'))).toEqual(['cable: attach reads · late · pushed without them'])
    } finally {
      vi.useRealTimers()
      await session.stop()
    }
  })

  it('an attach that fails pushes at once', async () => {
    const { session, port } = await connect(makeHost({ onDialAttached: () => Promise.reject(new Error('no store')) }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
      expect(firstList(port)).toEqual(['a1', 'a2'])
    } finally { await session.stop() }
  })

  // The tick runs on while the greeting waits: its list lacked the app's rows, and with the agent the dial was on before
  // the replug not on it, it landed the first agent over that record, which the greeting's push then kept.
  it('no list goes while the greeting waits for what the attach started, so a replug lands on the agent it was on', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const listed = [...AGENTS]
    let land: (() => void) | undefined
    const host = makeHost({
      listAgentSnapshot: async () => ({ agents: listed, tab: '', total: listed.length, view: 'machine' as const }),
      onDialAttached: () => new Promise<void>((resolve) => { land = resolve }),
    })
    let port!: LoopbackPort
    const session = new CableSession(host, tmpLog(), async (onData, onClosed) => (port = new LoopbackPort(onData, onClosed)))
    session.recordFocus('app-1')
    session.start()
    try {
      await vi.waitFor(() => expect(port).toBeDefined())
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(land).toBeDefined())
      // The session's tick, inside the wait: its ping goes, and no list (#5238; the machines went until then, as only the
      // agents waited).
      await vi.advanceTimersByTimeAsync(1_000)
      await vi.waitFor(() => expect(port.types()).toContain('ping'))
      for (let i = 0; i < 5; i++) await settle()
      expect(port.types()).not.toContain('machines.begin')
      expect(port.types()).not.toContain('agents.begin')
      listed.push({ id: 'app-1', name: 'Fix the build', engine: 'claude' })
      land!()
      await vi.waitFor(() => expect(port.types()).toContain('focus'))
      expect(firstList(port)).toEqual(['a1', 'a2', 'app-1'])
      expect(port.sent.filter((m) => m.t === 'focus').map((m) => m.agentId)).toEqual(['app-1'])
    } finally {
      vi.useRealTimers()
      await session.stop()
    }
  })

  // A list read already under way as the dial greets ends inside the wait: it lacked the app's rows, and went first. A list
  // waits for its port's first welcome (#5197), so the greeting is a dial's back on new firmware with its port open.
  it('a list read under way as the dial greets does not go while the greeting waits', async () => {
    const listed = [...AGENTS]
    const snapshot = () => ({ agents: [...listed], tab: '', total: listed.length, view: 'machine' as const })
    let held = false
    let read: (() => void) | undefined
    const lands: Array<() => void> = []
    const { session, port } = await connect(makeHost({
      listAgentSnapshot: () => !held ? Promise.resolve(snapshot())
        : new Promise((resolve) => { held = false; read = () => resolve(snapshot()) }),
      onDialAttached: () => new Promise<void>((resolve) => { lands.push(resolve) }),
    }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' })
      await vi.waitFor(() => expect(lands).toHaveLength(1))
      lands[0]()
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      const from = port.sent.length
      held = true
      const pushed = session.syncAgents(true)
      await vi.waitFor(() => expect(read).toBeDefined())
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '2.0.0' })
      await vi.waitFor(() => expect(lands).toHaveLength(2))
      read!()
      await pushed
      for (let i = 0; i < 5; i++) await settle()
      const since = () => port.sent.slice(from)
      expect(since().map((m) => m.t)).not.toContain('agents.begin')
      listed.push({ id: 'app-1', name: 'Fix the build', engine: 'claude' })
      lands[1]()
      await vi.waitFor(() => expect(since().map((m) => m.t)).toContain('agents.end'))
      const begin = since().findIndex((m) => m.t === 'agents.begin')
      const end = since().findIndex((m) => m.t === 'agents.end')
      expect(since().slice(begin, end).filter((m) => m.t === 'agent').map((m) => m.id)).toEqual(['a1', 'a2', 'app-1'])
    } finally { await session.stop() }
  })

  // A dial that greets again inside the wait (back on new firmware, its port reopened) starts reads of its own: the
  // first wait's late end let the first greeting's list go before them.
  it('a greeting inside another\'s wait holds every list until its own reads land', async () => {
    const listed = [...AGENTS]
    const lands: Array<() => void> = []
    const { session, port } = await connect(makeHost({
      listAgents: async () => listed,
      agentTotal: () => listed.length,
      onDialAttached: () => new Promise<void>((resolve) => { lands.push(resolve) }),
    }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1' })
      await vi.waitFor(() => expect(lands).toHaveLength(1))
      await vi.advanceTimersByTimeAsync(300)
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '2' })
      await vi.waitFor(() => expect(lands).toHaveLength(2))
      // The first wait ends, late; the second's reads are under way still.
      await vi.advanceTimersByTimeAsync(300)
      for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0)
      expect(port.types()).not.toContain('agents.begin')
      listed.push({ id: 'app-1', name: 'Fix the build', engine: 'claude' })
      lands[1]()
      await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
      expect(firstList(port)).toEqual(['a1', 'a2', 'app-1'])
    } finally {
      vi.useRealTimers()
      await session.stop()
    }
  })
})

describe('speak an answer, then review', () => {
  const qs = [{ key: 'scope', q: 'Which scope?', options: ['File', 'Project'], multi: false, canText: true }]
  async function prepare(over: Partial<CableHost> = {}) {
    const answerReviewed = vi.fn<NonNullable<CableHost['answerReviewed']>>(async () => ({ ok: true }))
    const host = makeHost({ answerReviewed, canSpeakQuestion: () => true, transcribe: async () => transcription('Only the parser, please.'), ...over })
    const c = await connect(host)
    c.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' }); await settle()
    await c.session.question('a1', 'q-speak', qs)
    c.port.say({ t: 'question.read', agentId: 'a1', requestId: 'read' })
    await vi.waitFor(() => expect(c.port.types()).toContain('question.state'))
    const token = c.port.sent.find(m => m.t === 'question.state')!.token
    return { ...c, token, answerReviewed }
  }
  it('returns recognized words for review with no agent input, then delivers the exact approved draft once', async () => {
    const { session, port, host, token, answerReviewed } = await prepare()
    try {
      port.say({ t: 'voice.begin', agentId: 'a1', questionToken: token, questionIndex: 0, uploadId: 'speech-q' })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end' })
      await vi.waitFor(() => expect(port.types()).toContain('voice.question'))
      const draft = port.sent.find(m => m.t === 'voice.question')!
      expect(draft).toMatchObject({ agentId: 'a1', token, questionIndex: 0, text: 'Only the parser, please.', uploadId: 'speech-q' })
      expect(answerReviewed).not.toHaveBeenCalled(); expect(host.sendTurn).not.toHaveBeenCalled()
      const submit = { t: 'answer.reviewed', agentId: 'a1', requestId: 'send', token, choices: [0], drafts: [draft.draftId] }
      port.say(submit); port.say(submit)
      await vi.waitFor(() => expect(answerReviewed).toHaveBeenCalledTimes(1))
      expect(answerReviewed.mock.calls[0][0]).toMatchObject({ freeTextKeys: ['scope'], answers: { scope: 'Only the parser, please.' } })
    } finally { await session.stop() }
  })
  it.each(['discard', 'close', 'replace', 'disconnect'] as const)('drops a late transcript after %s', async reason => {
    let resolve!: (s: string) => void
    const transcribe = vi.fn(() => new Promise<Transcription>(r => { resolve = (text) => r(transcription(text)) }))
    const { session, port, host, token, answerReviewed } = await prepare({ transcribe })
    try {
      port.say({ t: 'voice.begin', agentId: 'a1', questionToken: token, questionIndex: 0, uploadId: 'speech-q' })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end' })
      await vi.waitFor(() => expect(transcribe).toHaveBeenCalled())
      if (reason === 'discard') port.say({ t: 'voice.abort', uploadId: 'speech-q' })
      if (reason === 'close') await session.questionClose('a1', 'q-speak')
      if (reason === 'replace') await session.question('a1', 'q-new', qs)
      if (reason === 'disconnect') await port.close()
      resolve('This must not send'); await settle(); await settle()
      expect(port.types()).not.toContain('voice.question')
      expect(answerReviewed).not.toHaveBeenCalled(); expect(host.sendTurn).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })
  it.each([{ questionIndex: 0 }, { questionToken: 'wrong', questionIndex: 0 },
    { questionToken: 'bad', questionIndex: -1 }, { questionToken: null }])('never routes malformed question voice: %j', async metadata => {
    const transcribe = vi.fn(async () => transcription('wrong')), route = vi.fn()
    const { session, port, host, answerReviewed } = await prepare({ transcribe, route })
    try {
      port.say({ t: 'voice.begin', agentId: 'a1', ...metadata, uploadId: 'speech-q' })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end' })
      await vi.waitFor(() => expect(port.types()).toContain('voice.error'))
      expect(transcribe).not.toHaveBeenCalled(); expect(route).not.toHaveBeenCalled()
      expect(answerReviewed).not.toHaveBeenCalled(); expect(host.sendTurn).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })
  it('does not offer speech without a capable local receiver', async () => {
    const { session, port } = await prepare({ canSpeakQuestion: () => false })
    try {
      const state = port.sent.find(m => m.t === 'question.state')!
      expect(state.questions).toMatchObject([{ canText: false }])
    } finally { await session.stop() }
  })
})

describe('task voice draft over the cable', () => {
  async function recorded(port: LoopbackPort, fields: Record<string, unknown> = {}, review = true) {
    const uploadId = `draft-${port.sent.length}`
    port.say({ t: 'voice.begin', uploadId, ...fields })
    for (const frame of heardClip()) port.pcm(frame)
    port.say({ t: 'voice.end', uploadId, review })
    await vi.waitFor(() => expect(port.sent.some(m => m.uploadId === uploadId && ['voice.draft','voice.error','voice.transcript'].includes(m.t as string))).toBe(true))
    return port.sent.find(m => m.uploadId === uploadId && m.t !== 'voice.quota')!
  }
  async function command(port: LoopbackPort, page: Record<string,unknown>, op: string, fields:Record<string,unknown>={}) {
    const requestId=`draft-cmd-${port.sent.length}`
    port.say({ t:'draft.command', draftId:page.id, revision:page.revision, requestId, op, ...fields })
    await vi.waitFor(()=>expect(port.sent.some(m=>m.requestId===requestId)).toBe(true))
    return port.sent.find(m=>m.requestId===requestId)!
  }
  it('reviews, replaces a section, appends, undoes, and sends once to the original recipient', async () => {
    const transcribe=vi.fn().mockResolvedValueOnce(transcription('First idea.')).mockResolvedValueOnce(transcription('Better idea.')).mockResolvedValueOnce(transcription('Keep the tests.'))
    const host=makeHost({transcribe}), {session,port}=await connect(host)
    try {
      let p=await recorded(port,{agentId:'a2'})
      expect(p).toMatchObject({ t:'voice.draft', agentId:'a2', text:'First idea.', active:true })
      expect(host.sendTurn).not.toHaveBeenCalled()
      p=await recorded(port,{draftId:p.id,draftRevision:p.revision,draftOp:'replace'},false)
      expect(p.text).toBe('Better idea.')
      p=await recorded(port,{draftId:p.id,draftRevision:p.revision,draftOp:'append'},false)
      expect(p.text).toBe('Better idea.\n\nKeep the tests.')
      p=await command(port,p,'undo'); expect(p.text).toBe('Better idea.')
      const receipt=await command(port,p,'send'); expect(receipt.sent).toBe(true)
      await command(port,p,'send')
      expect(host.sendTurn).toHaveBeenCalledExactlyOnceWith('a2','Better idea.', undefined, TELL)
      expect(host.focus).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })
  it('keeps selected text frozen through re-speaking and sending', async () => {
    const selectPassage=vi.fn<NonNullable<CableHost['selectPassage']>>(async () => ({ok:true,selectionId:'sel',revision:2,text:'const answer = 42;',excerpt:'const answer = 42;',rows:1,extending:false}))
    const transcribe=vi.fn().mockResolvedValueOnce(transcription('Explain.')).mockResolvedValueOnce(transcription('Simplify this.'))
    const host=makeHost({selectPassage,transcribe}), {session,port}=await connect(host)
    try {
      let p=await recorded(port,{agentId:'a2',selectionId:'sel',selectionRevision:2})
      expect(p.context).toBe('With selected text')
      p=await recorded(port,{draftId:p.id,draftRevision:p.revision,draftOp:'replace'},false)
      await command(port,p,'send')
      expect(host.sendTurn).toHaveBeenCalledTimes(1)
      const args=vi.mocked(host.sendTurn).mock.calls[0]
      expect(args[0]).toBe('a2'); expect(args[1]).toContain('Simplify this.'); expect(args[1]).toContain('const answer = 42;')
    } finally { await session.stop() }
  })
  it('discarding an unseen creation releases the next recording', async () => {
    const {host,session,port}=await connect()
    try {
      const p=await recorded(port,{agentId:'a1'})
      port.say({t:'voice.abort',uploadId:p.uploadId}); await settle()
      expect((await recorded(port,{agentId:'a2'})).t).toBe('voice.draft')
      expect(host.sendTurn).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })
  it.each([{draftId:'missing',draftRevision:1,draftOp:'replace'}, {draftId:null},
    {draftId:'id',draftRevision:1,draftOp:'append',agentId:'a2'},
    {draftId:'id',draftRevision:1,draftOp:'replace',formId:'form'}])('never routes malformed draft speech %j', async fields => {
    const host=makeHost({transcribe:vi.fn(async()=> transcription('No fallback'))}), {session,port}=await connect(host)
    try {
      expect((await recorded(port,fields,false)).t).toBe('voice.error')
      expect(host.sendTurn).not.toHaveBeenCalled(); expect(host.transcribe).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })
  it('requires a named recipient for initial review', async () => {
    const host=makeHost({route:vi.fn(),routeInWindow:vi.fn()}),{session,port}=await connect(host)
    try {
      expect((await recorded(port)).t).toBe('voice.error')
      expect(host.route).not.toHaveBeenCalled();expect(host.routeInWindow).not.toHaveBeenCalled();expect(host.sendTurn).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })
  it('ignores an old voice.end and keeps the new capture alive', async () => {
    const {host,session,port}=await connect()
    try {
      port.say({t:'voice.begin',agentId:'a1',uploadId:'new'})
      for (const frame of heardClip()) port.pcm(frame)
      port.say({t:'voice.end',uploadId:'old',review:true});await settle()
      expect(port.types()).not.toContain('voice.draft');expect(host.sendTurn).not.toHaveBeenCalled()
      port.say({t:'voice.end',uploadId:'new',review:true})
      await vi.waitFor(()=>expect(port.types()).toContain('voice.draft'))
    } finally { await session.stop() }
  })
  it('does not apply late transcription after the draft was discarded', async () => {
    let resolve!:(v:string)=>void
    const transcribe=vi.fn().mockResolvedValueOnce(transcription('Keep me.')).mockImplementationOnce(()=>new Promise<Transcription>(r=>{resolve=(text)=>r(transcription(text))}))
    const host=makeHost({transcribe}),{session,port}=await connect(host)
    try {
      const p=await recorded(port,{agentId:'a1'})
      port.say({t:'voice.begin',draftId:p.id,draftRevision:p.revision,draftOp:'replace',uploadId:'late'})
      for (const frame of heardClip()) port.pcm(frame)
      port.say({t:'voice.end',uploadId:'late'})
      await vi.waitFor(()=>expect(transcribe).toHaveBeenCalledTimes(2));await command(port,p,'discard')
      resolve('Too late.');await settle();await settle()
      expect(port.sent.some(m=>m.t==='voice.draft' && m.uploadId==='late')).toBe(false)
      expect(host.sendTurn).not.toHaveBeenCalled()
    } finally {await session.stop()}
  })
  it('keeps a carried quote through discard and consumes only the accepted send', async () => {
    const selectPassage=vi.fn<NonNullable<CableHost['selectPassage']>>(async()=>({ok:true,selectionId:'sel',revision:2,text:'  original\nsource',excerpt:'original source',rows:2,extending:true}))
    const host=makeHost({selectPassage}),{session,port}=await connect(host)
    try {
      port.say({t:'carry.prepare',carryId:'quote',requestId:'prepare',agentId:'a1',selectionId:'sel',revision:2})
      await vi.waitFor(()=>expect(port.types()).toContain('carry.state'))
      let p=await recorded(port,{agentId:'a2',carryId:'quote'})
      expect(p.context).toContain('Fix login screen');expect(host.sendTurn).not.toHaveBeenCalled()
      await command(port,p,'discard')
      p=await recorded(port,{agentId:'a2',carryId:'quote'})
      expect(p.t).toBe('voice.draft')
      expect(await command(port,p,'send')).toMatchObject({sent:true,carryId:'quote'})
      expect(vi.mocked(host.sendTurn).mock.calls[0][1]).toContain('>   original\n> source')
      expect((await recorded(port,{agentId:'a2',carryId:'quote'})).t).toBe('voice.error')
      expect(host.sendTurn).toHaveBeenCalledTimes(1)
    } finally {await session.stop()}
  })
  it('preserves the draft when cancelling an edit whose reply already arrived', async () => {
    const host=makeHost({transcribe:vi.fn().mockResolvedValueOnce(transcription('Original.')).mockResolvedValueOnce(transcription('Edited.'))}),{session,port}=await connect(host)
    try {
      let p=await recorded(port,{agentId:'a1'})
      p=await recorded(port,{draftId:p.id,draftRevision:p.revision,draftOp:'replace'},false)
      port.say({t:'voice.abort',uploadId:p.uploadId});await settle()
      expect(await command(port,p,'state')).toMatchObject({active:true,text:'Edited.'})
      expect(host.sendTurn).not.toHaveBeenCalled()
    } finally {await session.stop()}
  })
  // #6367: an update waits while a message is open (lib/voiceOpen.ts).
  describe('tells the host how long its voice may still be open', () => {
    const SPEAKING = 615_000, ANSWER = 240_000, DRAFT = 600_000
    /** The times told, in ms, to the nearest second: the clock runs on between a change and its telling. */
    function told() {
      const voiceOpen = vi.fn<NonNullable<CableHost['voiceOpen']>>()
      return { voiceOpen, times: () => voiceOpen.mock.calls.map(([, ms]) => Math.round(ms / 1_000) * 1_000) }
    }
    it('from its begin until its words reached the agent', async () => {
      const { voiceOpen, times } = told()
      let reached!: () => void
      const sendTurn = vi.fn(() => new Promise<{ ok: true }>((resolve) => { reached = () => resolve({ ok: true }) }))
      const host = makeHost({ voiceOpen, sendTurn }), { session, port } = await connect(host)
      try {
        port.say({ t: 'voice.begin', agentId: 'a1', uploadId: 'v1' })
        await vi.waitFor(() => expect(times()).toEqual([SPEAKING]))
        for (const frame of heardClip()) port.pcm(frame)
        port.say({ t: 'voice.end', uploadId: 'v1' })
        await vi.waitFor(() => expect(sendTurn).toHaveBeenCalled())
        expect(times()).toEqual([SPEAKING, ANSWER])
        reached()
        await vi.waitFor(() => expect(times()).toEqual([SPEAKING, ANSWER, 0]))
        expect(voiceOpen.mock.calls.every(([dial]) => dial === session)).toBe(true)
      } finally { await session.stop() }
    })
    it('no longer once it is cancelled, or the dial is pulled out', async () => {
      const { voiceOpen, times } = told()
      const { session, port } = await connect(makeHost({ voiceOpen }))
      port.say({ t: 'voice.begin', agentId: 'a1', uploadId: 'v1' })
      port.say({ t: 'voice.abort', uploadId: 'v1' })
      await vi.waitFor(() => expect(times()).toEqual([SPEAKING, 0]))
      port.say({ t: 'voice.begin', agentId: 'a1', uploadId: 'v2' })
      await vi.waitFor(() => expect(times()).toHaveLength(3))
      await session.stop()
      expect(times()).toEqual([SPEAKING, 0, SPEAKING, 0])
    })
    it('while a draft of it waits to be sent, and no longer once it is sent or discarded', async () => {
      const { voiceOpen, times } = told()
      const { session, port } = await connect(makeHost({ voiceOpen, sendTurn: vi.fn(async () => ({ ok: true as const })) }))
      try {
        let p = await recorded(port, { agentId: 'a2' })
        await vi.waitFor(() => expect(times().at(-1)).toBe(DRAFT))
        await command(port, p, 'send')
        await vi.waitFor(() => expect(times().at(-1)).toBe(0))
        p = await recorded(port, { agentId: 'a2' })
        await vi.waitFor(() => expect(times().at(-1)).toBe(DRAFT))
        await command(port, p, 'discard')
        await vi.waitFor(() => expect(times().at(-1)).toBe(0))
      } finally { await session.stop() }
    })
    it.each(['words', 'a draft', 'a spoken answer'])('while %s are being sent, though the dial was pulled out meanwhile', async (what) => {
      const { voiceOpen, times } = told()
      let reached!: () => void
      const send = vi.fn(() => new Promise<{ ok: true }>((resolve) => { reached = () => resolve({ ok: true }) }))
      const { session, port } = await connect(makeHost({ voiceOpen, sendTurn: send, answerReviewed: send, canSpeakQuestion: () => true,
        transcribe: async () => transcription('Only the parser, please.') }))
      if (what === 'a draft') void command(port, await recorded(port, { agentId: 'a2' }), 'send').catch(() => {})
      else {
        port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' }); await settle()
        await session.question('a1', 'q-speak', [{ key: 'scope', q: 'Which scope?', options: ['File', 'Project'], multi: false, canText: true }])
        port.say({ t: 'question.read', agentId: 'a1', requestId: 'read' })
        await vi.waitFor(() => expect(port.types()).toContain('question.state'))
        const token = port.sent.find((m) => m.t === 'question.state')!.token
        const asked = what === 'a spoken answer' ? { questionToken: token, questionIndex: 0 } : {}
        port.say({ t: 'voice.begin', agentId: 'a1', uploadId: 'v1', ...asked })
        for (const frame of heardClip()) port.pcm(frame)
        port.say({ t: 'voice.end', uploadId: 'v1' })
        if (what === 'a spoken answer') {
          await vi.waitFor(() => expect(port.types()).toContain('voice.question'))
          const { draftId } = port.sent.find((m) => m.t === 'voice.question')!
          port.say({ t: 'answer.reviewed', agentId: 'a1', requestId: 'send', token, choices: [0], drafts: [draftId] })
        }
      }
      await vi.waitFor(() => expect(send).toHaveBeenCalled())
      await session.stop()
      expect(times().at(-1)).toBe(ANSWER)
      reached()
      await vi.waitFor(() => expect(times().at(-1)).toBe(0))
    })
    it('while a draft is being sent, however late, and no longer once the send failed: it cannot be sent again', async () => {
      const { voiceOpen, times } = told()
      let refuse!: () => void
      const sendTurn = vi.fn(() => new Promise<{ ok: false; message: string }>((resolve) => { refuse = () => resolve({ ok: false, message: 'Not sent.' }) }))
      const { session, port } = await connect(makeHost({ voiceOpen, sendTurn }))
      try {
        const p = await recorded(port, { agentId: 'a2' })
        await vi.waitFor(() => expect(times().at(-1)).toBe(DRAFT))
        const sending = command(port, p, 'send')
        await vi.waitFor(() => expect(sendTurn).toHaveBeenCalled())
        expect(times().at(-1)).toBe(DRAFT)
        refuse()
        await sending
        await vi.waitFor(() => expect(times().at(-1)).toBe(0))
      } finally { await session.stop() }
    })
    it('while a spoken answer to a question waits to be submitted, until it reached the agent', async () => {
      const { voiceOpen, times } = told()
      let reached!: () => void
      const answerReviewed = vi.fn(() => new Promise<{ ok: true }>((resolve) => { reached = () => resolve({ ok: true }) }))
      const { session, port } = await connect(makeHost({ voiceOpen, answerReviewed, canSpeakQuestion: () => true,
        transcribe: async () => transcription('Only the parser, please.') }))
      try {
        port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' }); await settle()
        await session.question('a1', 'q-speak', [{ key: 'scope', q: 'Which scope?', options: ['File', 'Project'], multi: false, canText: true }])
        port.say({ t: 'question.read', agentId: 'a1', requestId: 'read' })
        await vi.waitFor(() => expect(port.types()).toContain('question.state'))
        const token = port.sent.find((m) => m.t === 'question.state')!.token
        port.say({ t: 'voice.begin', agentId: 'a1', questionToken: token, questionIndex: 0, uploadId: 'speech-q' })
        for (const frame of heardClip()) port.pcm(frame)
        port.say({ t: 'voice.end' })
        await vi.waitFor(() => expect(port.types()).toContain('voice.question'))
        await vi.waitFor(() => expect(times().at(-1)).toBe(DRAFT))
        const { draftId } = port.sent.find((m) => m.t === 'voice.question')!
        port.say({ t: 'answer.reviewed', agentId: 'a1', requestId: 'send', token, choices: [0], drafts: [draftId] })
        await vi.waitFor(() => expect(answerReviewed).toHaveBeenCalled())
        expect(times().at(-1)).toBe(DRAFT)
        reached()
        await vi.waitFor(() => expect(times().at(-1)).toBe(0))
      } finally { await session.stop() }
    })
    it('a host that throws costs the voice nothing, and says so', async () => {
      const lines: string[] = []
      const host = makeHost({ log: (line) => lines.push(line), voiceOpen: () => { throw new Error('/private/path') } })
      const { session, port } = await connect(host)
      try {
        expect((await recorded(port, { agentId: 'a1' }, false)).t).toBe('voice.transcript')
        expect(lines.some((line) => line.startsWith('cable: voice open not told'))).toBe(true)
        expect(lines.join('\n')).not.toContain('/private/path')
      } finally { await session.stop() }
    })
  })
  it('a sent draft tells the counts when its send began, once', async () => {
    stillClock()
    const voiceEnded = vi.fn()
    let began = 0
    const sendTurn = vi.fn(async () => {
      began = Date.now()
      vi.setSystemTime(began + 500)
      return { ok: true as const }
    })
    const host = makeHost({ sendTurn, voiceEnded }), { session, port } = await connect(host)
    try {
      const p = await recorded(port, { agentId: 'a2' })
      await command(port, p, 'send')
      await command(port, p, 'send')
      expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'other' }], [{ outcome: 'draft_sent', agentId: 'a2', since: began }]])
    } finally { await session.stop() }
  })
  it.each([['voice', false], ['draft', true]] as const)('a %s that went by Codex\'s queue tells the counts so', async (_, review) => {
    const voiceEnded = vi.fn()
    const host = makeHost({ sendTurn: vi.fn(async () => ({ ok: true as const, late: true as const })), voiceEnded }), { session, port } = await connect(host)
    try {
      const p = await recorded(port, { agentId: 'a2' }, review)
      if (review) await command(port, p, 'send')
      expect(voiceEnded.mock.lastCall).toEqual([expect.objectContaining({ outcome: review ? 'draft_sent' : 'sent', agentId: 'a2', late: true })])
    } finally { await session.stop() }
  })
  it('a draft whose send returns nothing is told too', async () => {
    const voiceEnded = vi.fn()
    const host = makeHost({ sendTurn: vi.fn(async () => undefined), voiceEnded }), { session, port } = await connect(host)
    try {
      const p = await recorded(port, { agentId: 'a2' })
      expect((await command(port, p, 'send')).sent).toBe(true)
      expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'other' }], [{ outcome: 'draft_sent', agentId: 'a2', since: expect.any(Number) }]])
    } finally { await session.stop() }
  })
  it.each<[string, string, CableHost['sendTurn']]>([
    ['refused', 'send', async () => ({ ok: false, message: 'Busy' })],
    ['thrown', 'send', async () => { throw new Error('gone') }],
    ['discarded', 'discard', async () => ({ ok: true })],
    ['still unsent', 'state', async () => ({ ok: true })],
  ])('a draft %s tells the counts of no send', async (_, op, sendTurn) => {
    const voiceEnded = vi.fn()
    const host = makeHost({ sendTurn, voiceEnded }), { session, port } = await connect(host)
    try {
      const p = await recorded(port, { agentId: 'a2' })
      await command(port, p, op)
      expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'other' }]])
    } finally { await session.stop() }
  })
  it('a count that throws as a draft is sent changes nothing the dial is told', async () => {
    const selectPassage = vi.fn<NonNullable<CableHost['selectPassage']>>(async () => ({ ok: true, selectionId: 'sel', revision: 2, text: 'source', excerpt: 'source', rows: 1, extending: true }))
    const voiceEnded = vi.fn(() => { throw new Error('count failed') })
    const host = makeHost({ selectPassage, voiceEnded }), { session, port } = await connect(host)
    try {
      port.say({ t: 'carry.prepare', carryId: 'quote', requestId: 'prepare', agentId: 'a1', selectionId: 'sel', revision: 2 })
      await vi.waitFor(() => expect(port.types()).toContain('carry.state'))
      const p = await recorded(port, { agentId: 'a2', carryId: 'quote' })
      expect(await command(port, p, 'send')).toMatchObject({ sent: true, carryId: 'quote' })
      // The recording's end and the draft's.
      expect(voiceEnded).toHaveBeenCalledTimes(2)
      expect((await recorded(port, { agentId: 'a2', carryId: 'quote' })).t).toBe('voice.error')
    } finally { await session.stop() }
  })

})


// Words from the dial that reached an agent close its cards (cable/notices.ts `spoken`), any dial's.
describe('plain voice that reached an agent', () => {
  const READ = { ok: true as const, selectionId: 'sel', revision: 2, text: 'const answer = 42;', excerpt: 'const answer = 42;', rows: 1, extending: false }
  async function talk(over: Partial<CableHost> = {}) {
    const spoke = vi.fn()
    const c = await connect(makeHost({ spoke, ...over }))
    onTestFinished(() => c.session.stop())
    let asked = 0
    /** One recording, from the press to the release. */
    const speak = (begin: Record<string, unknown> = {}, end: Record<string, unknown> = {}) => {
      const uploadId = `spoke-${++asked}`
      c.port.say({ t: 'voice.begin', uploadId, ...begin })
      for (const frame of heardClip()) c.port.pcm(frame)
      c.port.say({ t: 'voice.end', uploadId, ...end })
      return uploadId
    }
    /** A recording, and what the dial was told of it. */
    const said = async (begin: Record<string, unknown> = {}, end: Record<string, unknown> = {}) => {
      const uploadId = speak(begin, end)
      const answer = () => c.port.sent.find(m => m.uploadId === uploadId && m.t !== 'voice.quota')
      await vi.waitFor(() => expect(answer()).toBeDefined())
      return answer()!
    }
    const draft = async (page: Record<string, unknown>, op: string) => {
      const requestId = `spoke-cmd-${++asked}`
      c.port.say({ t: 'draft.command', draftId: page.id, revision: page.revision, requestId, op })
      await vi.waitFor(() => expect(c.port.sent.some(m => m.requestId === requestId)).toBe(true))
      return c.port.sent.find(m => m.requestId === requestId)!
    }
    const carry = async () => {
      c.port.say({ t: 'carry.prepare', carryId: 'quote', requestId: 'prepare', agentId: 'a2', selectionId: 'sel', revision: 2 })
      await vi.waitFor(() => expect(c.port.types()).toContain('carry.state'))
    }
    return { ...c, spoke, speak, said, draft, carry }
  }

  // The count first: a card's wait ends by the close, and words told later, queued behind a turn, could not claim it.
  it('told once, after the send answered and the count, before the dial is told', async () => {
    const order: string[] = []
    const told = () => port.types().includes('voice.transcript') ? ' late' : ''
    const { port, said } = await talk({
      sendTurn: async () => { await settle(); order.push('answered'); return { ok: true } },
      voiceEnded: ({ outcome }) => { order.push(`${outcome}${told()}`) },
      spoke: (agentId) => { order.push(`spoke ${agentId}${told()}`) },
    })
    expect((await said({ agentId: 'a1' })).t).toBe('voice.transcript')
    expect(order).toEqual(['answered', 'sent', 'spoke a1'])
  })

  it('told of the router\'s pick, and of a send that returns nothing', async () => {
    const { spoke, said } = await talk()
    await said()
    expect(spoke.mock.calls).toEqual([['a1']])
  })

  // Every dial's words close cards, the Pro's too (Diego, 2026-11-30).
  it('told of a Harness Pro\'s voice too', async () => {
    const { port, spoke, said } = await talk()
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', proto: 3, ...PRO }); await settle()
    expect((await said({ agentId: 'a1' })).t).toBe('voice.transcript')
    expect(spoke.mock.calls).toEqual([['a1']])
  })

  it.each<[string, CableHost['sendTurn']]>([
    ['refused', async () => ({ ok: false, message: 'Busy' })],
    ['thrown', async () => { throw new Error('gone') }],
  ])('a %s send closes nothing, a voice\'s or a draft\'s', async (_, sendTurn) => {
    const { spoke, said, draft } = await talk({ sendTurn })
    expect((await said({ agentId: 'a1' })).t).toBe('voice.error')
    expect((await draft(await said({ agentId: 'a1' }, { review: true }), 'send')).sent).not.toBe(true)
    expect(spoke).not.toHaveBeenCalled()
  })

  it('a send not answered yet closes nothing', async () => {
    let answer!: (sent: { ok: true }) => void
    const sendTurn = vi.fn(() => new Promise<{ ok: true }>((resolve) => { answer = resolve }))
    const { spoke, speak } = await talk({ sendTurn })
    speak({ agentId: 'a1' })
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalled())
    await settle()
    expect(spoke).not.toHaveBeenCalled()
    answer({ ok: true })
    await vi.waitFor(() => expect(spoke.mock.calls).toEqual([['a1']]))
  })

  it('a draft is told once, at its Send, never at its recording', async () => {
    const { spoke, said, draft } = await talk()
    const page = await said({ agentId: 'a2' }, { review: true })
    expect(page.t).toBe('voice.draft')
    expect(spoke).not.toHaveBeenCalled()
    await draft(page, 'send')
    await draft(page, 'send')
    expect(spoke.mock.calls).toEqual([['a2']])
  })

  it('a draft discarded closes nothing', async () => {
    const { spoke, said, draft } = await talk()
    await draft(await said({ agentId: 'a2' }, { review: true }), 'discard')
    expect(spoke).not.toHaveBeenCalled()
  })

  it('the window\'s pick is told, before the dial is', async () => {
    const told: string[][] = []
    const { port, said } = await talk({
      routeInWindow: async () => ({ t: 'sent', agentId: 'a2' }),
      spoke: (agentId) => { told.push([agentId, ...port.types().filter(t => t === 'voice.transcript')]) },
    })
    await said()
    expect(told).toEqual([['a2']])
  })

  // The window delivers what it picks: an abort while it picks does not take the words back.
  it('the window\'s pick is told though its recording was aborted meanwhile', async () => {
    let picked!: (route: { t: 'sent'; agentId: string }) => void
    const routeInWindow = vi.fn(() => new Promise<{ t: 'sent'; agentId: string }>((resolve) => { picked = resolve }))
    const { port, spoke, speak } = await talk({ routeInWindow })
    const uploadId = speak()
    await vi.waitFor(() => expect(routeInWindow).toHaveBeenCalled())
    port.say({ t: 'voice.abort', uploadId }); await settle()
    picked({ t: 'sent', agentId: 'a2' })
    await vi.waitFor(() => expect(spoke.mock.calls).toEqual([['a2']]))
  })

  it('words with a selection are told', async () => {
    const { spoke, said, host } = await talk({ selectPassage: async () => READ })
    await said({ agentId: 'a2', selectionId: 'sel', selectionRevision: 2 })
    expect(vi.mocked(host.sendTurn).mock.calls[0][1]).toContain(READ.text)
    expect(spoke.mock.calls).toEqual([['a2']])
  })

  it('words with a carried passage are told, of the agent they went to', async () => {
    const { spoke, said, carry } = await talk({ selectPassage: async () => READ })
    await carry()
    expect(await said({ agentId: 'a1', carryId: 'quote' })).toMatchObject({ t: 'voice.transcript', carryId: 'quote' })
    expect(spoke.mock.calls).toEqual([['a1']])
  })

  it('a question\'s answer closes nothing', async () => {
    const { session, port, spoke, said } = await talk({ answerReviewed: async () => ({ ok: true }), canSpeakQuestion: () => true })
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' }); await settle()
    await session.question('a1', 'q-speak', [{ key: 'scope', q: 'Which scope?', options: ['File', 'Project'], multi: false, canText: true }])
    port.say({ t: 'question.read', agentId: 'a1', requestId: 'read' })
    await vi.waitFor(() => expect(port.types()).toContain('question.state'))
    const token = port.sent.find(m => m.t === 'question.state')!.token
    const draft = await said({ agentId: 'a1', questionToken: token, questionIndex: 0 })
    expect(draft.t).toBe('voice.question')
    port.say({ t: 'answer.reviewed', agentId: 'a1', requestId: 'send', token, choices: [0], drafts: [draft.draftId] })
    await vi.waitFor(() => expect(port.sent.some(m => m.requestId === 'send')).toBe(true))
    expect(spoke).not.toHaveBeenCalled()
  })

  it('a draft\'s edit closes nothing', async () => {
    const { spoke, said } = await talk()
    const page = await said({ agentId: 'a2' }, { review: true })
    expect((await said({ draftId: page.id, draftRevision: page.revision, draftOp: 'append' })).t).toBe('voice.draft')
    expect(spoke).not.toHaveBeenCalled()
  })

  it.each<[string, string, Partial<CableHost>, Record<string, unknown>]>([
    ['a form', 'voice.form', { form: async (c) => ({ ok: true, active: true, canQuery: true, queryId: c.queryId, revision: 2 }) },
      { formId: 'form-one', formRevision: 2 }],
    ['a search', 'voice.search', { selectPassage: async (c) => c.op === 'read' ? READ : { ...READ, query: c.query, match: 0, matches: 0 } },
      { agentId: 'a2', searchId: 'sel', searchRevision: 2 }],
    ['Cancelled in the window', 'voice.error', { routeInWindow: async () => ({ t: 'cancelled' }) }, {}],
    ['a window still picking', 'voice.error', { routeInWindow: async () => ({ t: 'abandoned' }) }, {}],
    ['nothing heard', 'voice.error', { transcribe: async () => transcription('') }, { agentId: 'a1' }],
  ])('%s closes nothing', async (_, answer, over, begin) => {
    const { spoke, said } = await talk(over)
    expect((await said(begin)).t).toBe(answer)
    expect(spoke).not.toHaveBeenCalled()
  })

  it('a host that throws costs the dial nothing', async () => {
    const lines: string[] = []
    const spoke = vi.fn(() => { throw new Error('canary') })
    const { said, draft, carry } = await talk({ spoke, selectPassage: async () => READ, log: (line) => lines.push(line) })
    await carry()
    expect(await said({ agentId: 'a1', carryId: 'quote' })).toMatchObject({ t: 'voice.transcript', carryId: 'quote' })
    expect((await draft(await said({ agentId: 'a2' }, { review: true }), 'send')).sent).toBe(true)
    expect(spoke).toHaveBeenCalledTimes(2)
    expect(lines.filter(line => line.startsWith('cable: cards not closed'))).toHaveLength(2)
    expect(lines.filter(line => line.includes('canary'))).toEqual([])
  })
})

// The round dial opens a pane row by reading its agent's question, and a quota stop's row is a pane row with none open:
// the read answers that row's line, which the dial shows where a read failed, never `No readable question` (#5343).
describe('a question read of an agent stopped on its quota (#5343)', () => {
  const ROUND = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.6', proto: 3, appFilter: 'v1', questionTier: 'v1' }
  const NEEDS = { ...ROUND, needs: 'v1' }
  const LINE = 'Usage limit reached · Resets 15:40'
  const NONE = 'No readable question. Check the terminal.'
  const quota = (agentId: string, text = LINE, id = 'u0a1b2c3d'): NeedRow =>
    ({ id, agentId, engine: 'claude', text, at: 1, kind: 'pane', act: '', where: 'harness', takes: true })

  /** a1's read on a dial greeted with [hello], the desk holding [rows], after [before]. */
  async function read(rows: NeedRow[], hello: Record<string, unknown> = NEEDS, before?: (session: CableSession) => Promise<void>) {
    const { session, port } = await connect(makeHost({ needRows: () => rows }))
    onTestFinished(() => session.stop())
    port.say(hello)
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    await before?.(session)
    port.say({ t: 'question.read', agentId: 'a1', requestId: 'read-1' })
    await vi.waitFor(() => expect(port.types()).toContain('question.state'))
    return port.sent.find((m) => m.t === 'question.state')!
  }

  it('answers its agent\'s quota row\'s line', async () => {
    expect(await read([quota('a2', 'Out of credits', 'u11111111'), quota('a1')]))
      .toMatchObject({ agentId: 'a1', requestId: 'read-1', ok: false, error: LINE })
  })

  it('a question open beside it wins', async () => {
    const state = await read([quota('a1')], NEEDS, (session) =>
      session.question('a1', 'q1', [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }]))
    expect(state).toMatchObject({ ok: true, id: 'q1', questions: [{ q: 'Ship it?' }] })
    expect(state).not.toHaveProperty('error')
  })

  it.each<[string, NeedRow[], Record<string, unknown>]>([
    ['with no quota row of its agent', [quota('a2'), { ...quota('a1'), id: 'q0a1b2c3d' }], NEEDS],
    ['on a dial that does not say needs, which has no such row', [quota('a1')], ROUND],
  ])('%s, there is no readable question', async (_, rows, hello) => {
    expect(await read(rows, hello)).toMatchObject({ ok: false, error: NONE })
  })

  // The round dial keeps 119 bytes of a read's error (`error[120]`, ui_habitat.c): the longest line, a model name of 32
  // characters with a reset weeks ahead on a 12-hour clock, is whole there.
  it.each<[string, number, boolean, string]>([
    ['within a week, on a 24-hour clock', Date.UTC(2026, 11, 14, 0, 0), true, 'Resets Mon 00:00'],
    ['weeks ahead, on a 12-hour clock', Date.UTC(2026, 11, 28, 12, 0), false, 'Resets Dec 28 12:00 pm'],
  ])('the longest line, its reset %s, is read whole within the dial\'s 119 bytes', async (_, resets, h24, when) => {
    const limit = `M${'x'.repeat(31)}`
    const line = quotaLine({ kind: 'model', limit, resets }, Date.UTC(2026, 11, 8, 12, 0), { h24, offsetMin: () => 0 })
    expect(line).toBe(`${limit} limit reached · ${when}`)
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(119)
    expect(await read([quota('a1', line)])).toMatchObject({ ok: false, error: line })
  })
})

// A dialog the engine waits on is a pane row with none to answer (#5479): the round dial opens it by this read, which answers
// its fixed line, shown where a read failed, as a quota row's. A question open beside it is read.
describe('a question read of an agent at a dialog (#5479)', () => {
  const NEEDS = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.6', proto: 3, appFilter: 'v1', questionTier: 'v1', needs: 'v1' }
  const LINE = 'Choose a Claude account'
  const dialog: NeedRow = { id: 'd0a1b2c3d', agentId: 'a1', engine: 'claude', text: LINE, at: 1, kind: 'pane', act: '', where: 'Harness', takes: true }

  async function read(before?: (session: CableSession) => Promise<void>) {
    const { session, port } = await connect(makeHost({ needRows: () => [dialog] }))
    onTestFinished(() => session.stop())
    port.say(NEEDS)
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    await before?.(session)
    port.say({ t: 'question.read', agentId: 'a1', requestId: 'read-1' })
    await vi.waitFor(() => expect(port.types()).toContain('question.state'))
    return port.sent.find((m) => m.t === 'question.state')!
  }

  it('a dialog row is read as its line, shown with no answer (#5479)', async () => {
    expect(await read()).toEqual({ t: 'question.state', agentId: 'a1', requestId: 'read-1', name: 'Fix login screen',
      engine: 'claude', machine: '', ok: false, error: LINE })
  })

  it('a question open beside it is read', async () => {
    const state = await read((session) => session.question('a1', 'q1', [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }]))
    expect(state).toMatchObject({ ok: true, id: 'q1', questions: [{ q: 'Ship it?' }] })
    expect(state).not.toHaveProperty('error')
  })
})

// A stopped turn's row is a pane row with no question either (#5545): a round dial that still lists its agent opens it by
// this read, which answers its line, as a quota row's or a dialog's. Of the same agent, a quota or dialog row is still
// asked and is read first: a shell taken again by an engine at a dialog keeps the stop's row until a list reads it.
describe('a question read of an agent that stopped mid-turn (#5545)', () => {
  const NEEDS = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.6', proto: 3, appFilter: 'v1', questionTier: 'v1', needs: 'v1' }
  const stopped: NeedRow = { id: 's0a1b2c3d', agentId: 'a1', engine: 'claude', text: 'Stopped mid-turn', at: 1, kind: 'pane', act: '', where: 'Tim', takes: true }
  const dialog: NeedRow = { ...stopped, id: 'd0a1b2c3d', text: 'Choose a Claude account', at: 2 }

  async function read(rows: NeedRow[]) {
    const { session, port } = await connect(makeHost({ needRows: () => rows }))
    onTestFinished(() => session.stop())
    port.say(NEEDS)
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    port.say({ t: 'question.read', agentId: 'a1', requestId: 'read-1' })
    await vi.waitFor(() => expect(port.types()).toContain('question.state'))
    return port.sent.find((m) => m.t === 'question.state')!
  }

  it('a stopped row is read as its line, shown with no answer', async () => {
    expect(await read([stopped])).toMatchObject({ agentId: 'a1', requestId: 'read-1', ok: false, error: 'Stopped mid-turn' })
  })

  it('a dialog row of its agent is read before it', async () => {
    expect(await read([stopped, dialog])).toMatchObject({ ok: false, error: 'Choose a Claude account' })
  })
})

// Another computer's row has an id of this computer's own, which names no kind, so the row says it (#5683): it is read as
// the row it is there.
describe('a question read of another computer\'s agent (#5683)', () => {
  const NEEDS = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.6', proto: 3, appFilter: 'v1', questionTier: 'v1', needs: 'v1' }
  const NONE = 'No readable question. Check the terminal.'
  const theirs = (remote: NeedRow['remote'], text: string, n = 1): NeedRow =>
    ({ id: `r0a1b2c3${n}`, agentId: 'a1', engine: 'claude', text, at: n, kind: 'pane', act: '', where: 'Studio', takes: true, remote })
  const STOPPED = theirs('stopped', 'Stopped mid-turn')

  it.each<[string, NeedRow[], string]>([
    ['a quota row as its line', [theirs('quota', 'Out of credits')], 'Out of credits'],
    ['a dialog\'s row as its line', [theirs('dialog', 'Trust this folder?')], 'Trust this folder?'],
    ['a stopped row as its line', [STOPPED], 'Stopped mid-turn'],
    ['a quota row before an older stopped one', [STOPPED, theirs('quota', 'Out of credits', 2)], 'Out of credits'],
    ['a dialog\'s row before an older stopped one', [STOPPED, theirs('dialog', 'Trust this folder?', 2)], 'Trust this folder?'],
    // Its question comes by the fleet, and is gone here.
    ['a question\'s row as none', [theirs('question', 'Deploy now?')], NONE],
  ])('%s', async (_, rows, error) => {
    const { session, port } = await connect(makeHost({ needRows: () => rows }))
    onTestFinished(() => session.stop())
    port.say(NEEDS)
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    port.say({ t: 'question.read', agentId: 'a1', requestId: 'read-1' })
    await vi.waitFor(() => expect(port.types()).toContain('question.state'))
    expect(port.sent.find((m) => m.t === 'question.state')).toMatchObject({ requestId: 'read-1', ok: false, error })
  })
})

// A row with choices is drawn with them by a dial that picks. The round dial opens it by this read, as a question with the
// same choices (#5661), and its answer is a press on that row: never an answer to the agent's pane.
describe('a question read of an agent at its account\'s limit (#5661)', () => {
  const NEEDS = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.6', proto: 3, appFilter: 'v1', questionTier: 'v1', needs: 'v1' }
  const LINE = 'Work hit its limit (resets 3:45 pm)'
  const plain: NeedRow = { id: 'u0a1b2c3d', agentId: 'a1', engine: 'claude', text: LINE, at: 1, kind: 'pane', act: '', where: 'Tim', takes: true, pick: false }
  const offer: NeedRow = { ...plain, id: 'q0a1b2c3d', act: 'm', pick: true, replaces: plain.id,
    opts: [{ key: 'stop', label: 'Switch to Personal' }, { key: 'wait', label: 'Not now' }] }
  const MENU = [{ key: 'm', q: 'What do you want to do?', options: ['Stop', 'Wait'] }]

  async function read(rows: NeedRow[], before?: (session: CableSession) => Promise<void>) {
    const needsPick = vi.fn((id: string) => rows.some((row) => row.id === id)), answerReviewed = vi.fn(async () => ({ ok: true as const }))
    const { session, port } = await connect(makeHost({ needRows: () => rows, needsPick, answerReviewed }))
    onTestFinished(() => session.stop())
    port.say(NEEDS)
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    await before?.(session)
    port.say({ t: 'question.read', agentId: 'a1', requestId: 'read-1' })
    await vi.waitFor(() => expect(port.types()).toContain('question.state'))
    const state = port.sent.find((m) => m.t === 'question.state')!
    const send = async (choices: unknown, token = state.token) => {
      const had = port.sent.filter((m) => m.t === 'answer.receipt').length
      port.say({ t: 'answer.reviewed', agentId: 'a1', requestId: 'send-1', token, choices })
      await vi.waitFor(() => expect(port.sent.filter((m) => m.t === 'answer.receipt').length).toBe(had + 1))
      return port.sent.findLast((m) => m.t === 'answer.receipt')!
    }
    return { state, send, needsPick, answerReviewed }
  }

  it('is its line with its choices, and the one sent is pressed on that row alone', async () => {
    const { state, send, needsPick, answerReviewed } = await read([plain, offer])
    expect(state).toMatchObject({ agentId: 'a1', requestId: 'read-1', ok: true, submitted: false,
      questions: [{ q: LINE, options: ['Switch to Personal', 'Not now'], multi: false }] })
    expect(await send([2])).toMatchObject({ requestId: 'send-1', token: state.token, ok: true })
    expect([needsPick.mock.calls, answerReviewed.mock.calls]).toEqual([[[offer.id, 'wait']], []])
  })

  it('is read in the place of Claude Code\'s own menu, whose row it took', async () => {
    const { state, send, needsPick, answerReviewed } = await read([plain, offer], (session) => session.question('a1', 'm1', MENU))
    expect(state).toMatchObject({ ok: true, questions: [{ q: LINE }] })
    await send([1])
    expect([needsPick.mock.calls, answerReviewed.mock.calls]).toEqual([[[offer.id, 'stop']], []])
  })

  it('that menu alone is read as today, and answered in the pane', async () => {
    const menu: NeedRow = { ...offer, id: questionRowId('m1') }
    const { state, send, needsPick, answerReviewed } = await read([plain, menu], (session) => session.question('a1', 'm1', MENU))
    expect(state).toMatchObject({ ok: true, id: 'm1', questions: [{ options: ['Stop', 'Wait'] }] })
    await send([1])
    expect([needsPick.mock.calls.length, answerReviewed.mock.calls.length]).toEqual([0, 1])
  })

  it.each<[string, unknown]>([['none', []], ['none of it', [0]], ['two at once', [3]], ['one it has not', [4]], ['no number', ['1']], ['nothing', undefined]])(
    'a choice of %s presses nothing', async (_, choices) => {
      const { send, needsPick } = await read([plain, offer])
      expect(await send(choices)).toMatchObject({ ok: false })
      expect(needsPick).not.toHaveBeenCalled()
    })

  it('a row that changed since it was read takes no answer', async () => {
    const rows = [plain, offer]
    const { state, send, needsPick } = await read(rows)
    rows.splice(1, 1, { ...offer, id: 'qffffffff' })
    expect(await send([1])).toMatchObject({ ok: false, token: state.token, error: 'This question changed. Open it again.' })
    expect(needsPick).not.toHaveBeenCalled()
  })
})

// A dial that does not pick a menu's row (the round dial) reads Claude Code's usage-limit menu as the question it is, every
// row in it. Harness never types a row after its first two (#6018): on the credits form, that row spends from the dial.
describe("Claude Code's usage-limit menu answered as a question on a dial (#6018)", () => {
  const Q = 'What do you want to do?'
  const STOP = 'Stop and wait for limit to reset', WAIT = 'Wait here, then continue automatically at Dec 26 at 8am'
  const MENU = [{ key: Q, q: Q, options: [STOP, WAIT, 'Switch to usage credits'], multi: false }]
  /** An agent's own question in the menu's very words: it takes typed text, so it is no menu. */
  const OWN = [{ ...MENU[0], canText: true }]

  async function asked(questions: unknown) {
    const answerReviewed = vi.fn<NonNullable<CableHost['answerReviewed']>>(async () => ({ ok: true }))
    const c = await connect(makeHost({ answerReviewed }))
    onTestFinished(() => c.session.stop())
    c.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(c.port.types()).toContain('agents.end'))
    await c.session.question('a1', 'm1', questions)
    return { ...c, answerReviewed }
  }
  async function reviewed(questions: unknown) {
    const c = await asked(questions)
    c.port.say({ t: 'question.read', agentId: 'a1', requestId: 'read-1' })
    await vi.waitFor(() => expect(c.port.types()).toContain('question.state'))
    const { token } = c.port.sent.find((m) => m.t === 'question.state')!
    const send = async (choices: unknown) => {
      const had = c.port.sent.filter((m) => m.t === 'answer.receipt').length
      c.port.say({ t: 'answer.reviewed', agentId: 'a1', requestId: 'send-1', token, choices })
      await vi.waitFor(() => expect(c.port.sent.filter((m) => m.t === 'answer.receipt').length).toBe(had + 1))
      return c.port.sent.findLast((m) => m.t === 'answer.receipt')!
    }
    return { ...c, send }
  }

  it('reviewed: its third row is refused and sends the person to the computer; its first is answered after it', async () => {
    const { send, answerReviewed } = await reviewed(MENU)
    expect(await send([4])).toMatchObject({ ok: false, error: 'Choose on your computer.' })
    expect(answerReviewed).not.toHaveBeenCalled()
    expect(await send([1])).toMatchObject({ ok: true })
    expect(answerReviewed.mock.calls).toEqual([[expect.objectContaining({ answers: { [Q]: STOP }, selections: { [Q]: [STOP] } })]])
  })

  it('as an answer: its third row is refused, and its first two go', async () => {
    const { port, host } = await asked(MENU)
    port.say({ t: 'answer', agentId: 'a1', requestId: 'm1', answers: { [Q]: 'Switch to usage credits' } })
    await vi.waitFor(() => expect(port.types()).toContain('toast'))
    expect(host.answer).not.toHaveBeenCalled()
    port.say({ t: 'answer', agentId: 'a1', requestId: 'm1', answers: { [Q]: WAIT } })
    await vi.waitFor(() => expect(host.answer).toHaveBeenCalledWith('a1', 'm1', { [Q]: WAIT }))
  })

  // The core reads an answer under a key it was not asked with by its place, and one in other case or spacing by its words
  // (lib/questionController.ts pickAnswer): either is the menu's answer.
  it.each(['Which one?', 'what do you want to do?'])('as an answer under the key %j: its third row is refused', async (key) => {
    const { port, host } = await asked(MENU)
    port.say({ t: 'answer', agentId: 'a1', requestId: 'm1', answers: { [key]: 'Switch to usage credits' } })
    await vi.waitFor(() => expect(port.types()).toContain('toast'))
    expect(host.answer).not.toHaveBeenCalled()
  })

  it("an agent's own question in the same words is answered on any row", async () => {
    const { send, answerReviewed } = await reviewed(OWN)
    expect(await send([4])).toMatchObject({ ok: true })
    expect(answerReviewed.mock.calls).toEqual([[expect.objectContaining({ answers: { [Q]: 'Switch to usage credits' } })]])
  })
})

// An agent that stopped mid-turn with no end is a Needs you row; a dial older than `needs` is told it as one failed turn
// in the row's words (#5545).
describe('stoppedMidTurn', () => {
  const ROUND = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.6', proto: 3, appFilter: 'v1', questionTier: 'v1' }
  const NEEDS = { ...ROUND, needs: 'v1' }
  const errors = (port: LoopbackPort) => port.sent.filter((m) => m.t === 'turn.error')

  async function told(hello: Record<string, unknown>) {
    const { session, port } = await connect(makeHost({ needRows: () => [] }))
    onTestFinished(() => session.stop())
    port.say(hello)
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    await settle()
    await session.stoppedMidTurn('a1', 'Stopped mid-turn')
    await settle()
    return port
  }

  it('an older round dial gets one turn.error in the line for that agent, a dial that says needs gets none', async () => {
    expect(errors(await told(ROUND))).toEqual([{ t: 'turn.error', agentId: 'a1', message: 'Stopped mid-turn' }])
    expect(errors(await told(NEEDS))).toEqual([])
  })
})

// A press of Voice on a Needs you row names its card, and the desk says whom its words answer.
describe('a voice that answers a card (docs/plans/2026-11-30-notice-reply-design.md, "Voice, pressed")', () => {
  const ROUND = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.6', proto: 3, appFilter: 'v1', questionTier: 'v1' }
  const NEEDS = { ...ROUND, needs: 'v1' }
  const WORDS = 'fix the login screen'
  // Its agent is on no ring here: with a window on its tab, an agent outside Harness is on none.
  const PIN: ReplyPin = { id: '0a1b2c3d', agentId: 'o9', engine: 'claude', session: 'claude:s-9', line: 'Merge it?', at: 1_700_000_000_000 }
  const OTHER: ReplyPin = { ...PIN, id: '1b2c3d4e', agentId: 'a2', engine: 'codex', session: 'codex:t-2' }
  const PRESS = { agentId: 'o9', replyId: '0a1b2c3d' }
  const NAME = 'Ghostty agent'
  const NOT_SENT = 'Not sent. Try again.'
  const READ = { ok: true as const, selectionId: 'sel', revision: 2, text: 'const answer = 42;', excerpt: 'const answer = 42;', rows: 1, extending: false }
  const row = ({ id, agentId, engine, at }: ReplyPin): NeedRow => ({
    id, agentId, engine, text: 'Waiting · Merge it?', at, kind: 'card', act: 'v', where: 'Ghostty', newAt: performance.now(), takes: true,
  })
  const settled = async () => { for (let i = 0; i < 12; i++) await settle() }
  const held = <T>() => {
    let give!: (value: T) => void
    const value = new Promise<T>((resolve) => { give = resolve })
    return { value, give }
  }

  /** The desk: one card's row, a pin for it, and a send that takes the row away, as one that reached does. The session's
   *  clock stands still, so no tick of its own says a row. */
  function desk(over: Partial<CableHost> = {}) {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setInterval', 'clearInterval'], now: 1_700_000_060_000 })
    onTestFinished(() => { vi.useRealTimers() })
    const state = { rows: [row(PIN)] }
    const lines: string[] = []
    const told = {
      replyPin: vi.fn<NonNullable<CableHost['replyPin']>>(() => ({ ok: true, pin: PIN, name: NAME })),
      sendReply: vi.fn<NonNullable<CableHost['sendReply']>>(async ({ id }) => {
        state.rows = state.rows.filter((held) => held.id !== id)
        return { ok: true }
      }),
      clarify: vi.fn<NonNullable<CableHost['clarify']>>(async (id) => {
        state.rows = state.rows.filter((held) => held.id !== id)
        return { ok: true, agentId: PIN.agentId }
      }),
      bringAgent: vi.fn<NonNullable<CableHost['bringAgent']>>(async () => true),
      transcribe: vi.fn(async () => transcription(WORDS)), voiceEnded: vi.fn(), spoke: vi.fn(), onFault: vi.fn(),
      appFocus: vi.fn((): { machineId: string; agentId: string } | undefined => ({ machineId: 'mac-local', agentId: 'a2' })),
    }
    const host = makeHost({ needRows: () => state.rows, log: (line) => { lines.push(line) }, ...told, ...over })
    return { host, state, lines, ...told }
  }

  /** A dial on that host, greeted, and what it was sent and what the greeting asked forgotten. `order`: the kind of each
   *  frame since, and whatever a test puts between them. */
  async function dial(host: CableHost, says: Record<string, unknown> = NEEDS) {
    const c = await connect(host)
    onTestFinished(() => c.session.stop())
    c.port.say(says)
    await settled()
    c.port.sent.length = 0
    vi.mocked(host.appFocus!).mockClear()
    const order: string[] = []
    const write = c.port.write.bind(c.port)
    c.port.write = async (bytes) => {
      await write(bytes)
      order.push(String(c.port.sent.at(-1)?.t))
    }
    let uploads = 0
    const press = (begin: Record<string, unknown> = PRESS) => {
      const uploadId = `reply-${++uploads}`
      c.port.say({ t: 'voice.begin', uploadId, ...begin })
      for (const frame of heardClip()) c.port.pcm(frame)
      return uploadId
    }
    /** A whole recording, and what the dial was told of it. */
    const said = async (begin: Record<string, unknown> = PRESS, end: Record<string, unknown> = {}) => {
      const uploadId = press(begin)
      c.port.say({ t: 'voice.end', uploadId, ...end })
      await settled()
      return c.port.sent.filter((m) => m.uploadId === uploadId)
    }
    let commands = 0
    const draft = async (page: Record<string, unknown>, op: string) => {
      const requestId = `reply-cmd-${++commands}`
      c.port.say({ t: 'draft.command', draftId: page.id, revision: page.revision, requestId, op })
      await settled()
      return c.port.sent.find((m) => m.requestId === requestId)!
    }
    /** Each needs frame's rows, by their ids. */
    const rows = () => c.port.sent.filter((m) => m.t === 'needs').map((m) => (m.items as Array<{ id: string }>).map(({ id }) => id))
    return { ...c, order, press, said, draft, rows }
  }
  /** A machine list under way in the push chain until it is ended: what is queued after it waits. */
  function heldPush(session: CableSession, host: CableHost) {
    const list = held<void>()
    host.listMachines = async () => {
      await list.value
      return { machines: [LOCAL_ROW], source: 'backend' }
    }
    const pushed = session.syncMachines(true)
    return { end: async () => { list.give(); await pushed; await settled() } }
  }
  const error = (uploadId: string, message: string) => [{ t: 'voice.error', message, uploadId }]
  const transcript = (uploadId: string, over: Record<string, unknown> = {}) =>
    [{ t: 'voice.transcript', routeId: '', text: WORDS, agentId: 'o9', agentName: NAME, needsConfirm: false, uploadId, ...over }]

  describe('its words', () => {
    it('that went by Codex\'s queue tell the counts so', async () => {
      const { host, sendReply, voiceEnded } = desk()
      sendReply.mockResolvedValue({ ok: true, late: true })
      const { said } = await dial(host)
      await said()
      expect(voiceEnded.mock.calls).toEqual([[expect.objectContaining({ outcome: 'sent', card: true, late: true })]])
    })
    it.each([['with the window on another agent', { machineId: 'mac-local', agentId: 'a2' }], ['with no window\'s selection', undefined]])(
      'go with the pin, and to nobody else, %s', async (_, focused) => {
        const { host, replyPin, sendReply, appFocus, voiceEnded, spoke } = desk({ route: vi.fn(), routeInWindow: vi.fn() })
        appFocus.mockReturnValue(focused)
        const { said } = await dial(host)
        const now = Date.now()
        expect(await said()).toEqual(transcript('reply-1'))
        expect(replyPin.mock.calls).toEqual([['0a1b2c3d', 'o9']])
        expect(sendReply.mock.calls).toEqual([[PIN, WORDS, TELL]])
        expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'sent', agentId: 'o9', since: now, spoken: now, card: true,
          seconds: expect.any(Number) as number }]])
        // The send closed its card: spoke would count these words as the person's prompt to that agent.
        for (const other of [spoke, appFocus, host.sendTurn, host.route, host.routeInWindow, host.focus, host.openAgent]) {
          expect(other).not.toHaveBeenCalled()
        }
      })

    // The rows go out first, then the answer: the port closed between the two (#6058).
    it('that reach their agent as the session stops: the rows and the answer both go out before the port closes', async () => {
      const reached = held<void>()
      const { host, state } = desk({ sendReply: async () => { await reached.value; state.rows = []; return { ok: true } } })
      const { session, port, press, order } = await dial(host)
      const uploadId = press()
      port.say({ t: 'voice.end', uploadId })
      await settled()
      order.length = 0
      const turn = () => new Promise((resolve) => setImmediate(resolve))
      // A dial takes a frame in its own time, never within the turn that wrote it.
      const { write, close } = port
      port.write = async (bytes) => { await turn(); await write(bytes) }
      port.close = async (why) => { order.push('closed'); await close.call(port, why) }
      reached.give()
      await turn()
      await session.stop()
      expect(order).toEqual(['needs', 'voice.transcript', 'closed'])
    })

    // #5343, D5: a quota stop's row is a pane row of its own id, and its Reply is pinned as a card's.
    it('a press on a quota row pins it by its id', async () => {
      const QUOTA: ReplyPin = { ...PIN, id: 'u0a1b2c3d', line: 'Usage limit reached · Resets 15:40', quota: true }
      const replyPin = vi.fn<NonNullable<CableHost['replyPin']>>(() => ({ ok: true, pin: QUOTA, name: NAME }))
      const { host, sendReply } = desk({ replyPin })
      const { said } = await dial(host)
      expect(await said({ agentId: 'o9', replyId: 'u0a1b2c3d' })).toEqual(transcript('reply-1'))
      expect(replyPin.mock.calls).toEqual([['u0a1b2c3d', 'o9']])
      expect(sendReply.mock.calls).toEqual([[QUOTA, WORDS, TELL]])
    })

    // #5597: another computer's card is a row of its own id here, and its Reply is pinned as a card's.
    it('a press on another computer\'s card pins it by its row', async () => {
      const REMOTE: ReplyPin = { ...PIN, id: 'r0a1b2c3d' }
      const replyPin = vi.fn<NonNullable<CableHost['replyPin']>>(() => ({ ok: true, pin: REMOTE, name: NAME }))
      const { host, sendReply } = desk({ replyPin })
      const { said } = await dial(host)
      expect(await said({ agentId: 'o9', replyId: 'r0a1b2c3d' })).toEqual(transcript('reply-1'))
      expect(replyPin.mock.calls).toEqual([['r0a1b2c3d', 'o9']])
      expect(sendReply.mock.calls).toEqual([[REMOTE, WORDS, TELL]])
    })

    it('are told as the pin\'s agent and name, cut as the dial keeps it, for one of the ring too', async () => {
      const { host, voiceEnded } = desk({ replyPin: () => ({ ok: true, pin: { ...PIN, agentId: 'a1' }, name: `${'Ghostty '.repeat(8)}agent` }) })
      const { said } = await dial(host)
      expect(await said()).toEqual(
        transcript('reply-1', { agentId: 'a1', agentName: 'Ghostty Ghostty Ghostty Ghostty Ghostty' }))
      expect(voiceEnded.mock.calls).toEqual([[expect.objectContaining({ outcome: 'sent', agentId: 'a1' })]])
    })

    // A list read over a lane, or one that throws, costs the words nothing: whom they answer is the pin's to say.
    it('wait for no list', async () => {
      const { host, sendReply } = desk()
      const { said } = await dial(host)
      host.listAgents = async () => { throw new Error('no list') }
      expect(await said()).toEqual(transcript('reply-1'))
      expect(sendReply).toHaveBeenCalledTimes(1)
    })

    it('answer the card pinned at the press, though it went while they were recorded', async () => {
      const { host, replyPin, sendReply, state } = desk()
      const { port, press } = await dial(host)
      const uploadId = press()
      await settled()
      expect(replyPin).toHaveBeenCalledTimes(1)
      replyPin.mockReturnValue({ ok: false, message: 'Answered elsewhere.' })
      state.rows = []
      port.say({ t: 'voice.end', uploadId })
      await settled()
      expect(sendReply.mock.calls).toEqual([[PIN, WORDS, TELL]])
      expect(port.sent.filter((m) => m.uploadId)).toEqual(transcript(uploadId))
      expect(replyPin).toHaveBeenCalledTimes(1)
    })

    it.each([['empty', ''], ['blank', ' \n ']])('that are %s are not sent', async (_, words) => {
      const { host, sendReply, spoke, voiceEnded, transcribe } = desk()
      transcribe.mockResolvedValue(transcription(words))
      const { said, rows } = await dial(host)
      expect(await said()).toEqual(error('reply-1', "Didn't catch that"))
      for (const call of [sendReply, spoke, host.sendTurn]) expect(call).not.toHaveBeenCalled()
      expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'speech_no_words', agentId: 'o9' }]])
      expect(rows()).toEqual([])
    })

    it('that were not transcribed are not sent', async () => {
      const { host, sendReply, voiceEnded, transcribe } = desk()
      transcribe.mockRejectedValue(new Error('Voice is not available now.'))
      const { said } = await dial(host)
      expect(await said()).toEqual(error('reply-1', 'Voice failed. Try again.'))
      expect(sendReply).not.toHaveBeenCalled()
      expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'transcribe_failed', agentId: 'o9' }]])
    })

    // An agent no route reaches is refused before anything is recorded, as a plain voice's is, and the card stays.
    it.each<[string, Partial<CableHost>, string]>([
      ['whose app refuses them', { voiceRefusal: (id) => (id === 'o9' ? 'Restart Claude Code for voice.' : undefined) }, 'Restart Claude Code for voice.'],
      ['that takes none', { capsOf: () => 's', hostOf: () => 'ghostty' }, 'This agent is in Ghostty. Type your reply in Ghostty.'],
    ])('for an agent %s are not recorded', async (_, over, message) => {
      const { host, sendReply, transcribe } = desk(over)
      const { said } = await dial(host)
      expect(await said()).toEqual(error('reply-1', message))
      for (const call of [transcribe, sendReply]) expect(call).not.toHaveBeenCalled()
    })

    // A dial on a window's tab is asked of no machine list (cableHost.ts onMachine): its press was recorded and refused only
    // after the transcription. The agent's own entry refuses it at once when no route will come (Harness's plugin off in
    // its home); one that may still come keeps the send's wait for it (replySends.ts, #4829).
    it.each<[string, string | undefined]>([
      ['whose route will not come are not recorded', 'For voice, run: harness device claude enable'],
      ['whose route may still come are recorded and sent', undefined],
    ])('on a window\'s tab, for an outside agent %s', async (_, lasting) => {
      vi.useFakeTimers({ toFake: ['Date', 'performance', 'setInterval', 'clearInterval'], now: 1_700_000_060_000 })
      onTestFinished(() => { vi.useRealTimers() })
      const replyPin = vi.fn(() => ({ ok: true as const, pin: PIN, name: NAME }))
      const sendReply = vi.fn(async (): Promise<SendOutcome> => ({ ok: true }))
      const host = new DaemonCableHost({
        sessions: () => [{ agentId: 'h1', registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude', sessionId: 's-h1' }] as unknown as RegisteredSession[],
        displayName: (s) => s.agentId, machineName: () => 'this-mac', machineId: () => 'mac-local', computerId: () => 'abc',
        sendTurn: vi.fn(), stopTurn: vi.fn(), answer: vi.fn(), recent: () => [], recentAsks: () => [], log: () => {},
        needRows: () => [row(PIN)], replyPin, sendReply,
      })
      const o9: HostAgent = { id: 'o9', engine: 'claude', sessionId: 's-9', name: NAME, host: 'ghostty', app: 'ghostty',
        state: 'needs-you', lastActivityAt: 0, unseenDone: false }
      host.setRegistry(new HostRegistry([host.harness, { id: 'observed', list: () => [o9],
        capabilities: () => ({ status: true, voice: true, focus: false, answer: false }),
        voiceRefusal: () => 'For voice, run: harness device claude enable', lastingRefusal: () => lasting }]))
      host.setSwarms({ active: 't1', swarms: [{ id: 't1', name: 'Tab', agentIds: ['h1'], panes: 1 }], tiles: [] })
      vi.spyOn(host, 'appFocus')
      const transcribe = vi.spyOn(host, 'transcribe').mockResolvedValue(transcription(WORDS))
      onTestFinished(() => { vi.restoreAllMocks() })
      const { said } = await dial(host)
      const told = await said()
      if (lasting) {
        expect(told).toEqual(error('reply-1', lasting))
        for (const call of [transcribe, sendReply]) expect(call).not.toHaveBeenCalled()
      } else {
        expect(told.map(({ t }) => t)).not.toContain('voice.error')
        expect(sendReply.mock.calls).toEqual([[PIN, WORDS, TELL]])
      }
    })
  })

  describe('refused at Done, with nothing uploaded', () => {
    const FORM = { formId: 'form-one', formRevision: 2 }
    const SEARCH = { searchId: 'sel', searchRevision: 2 }
    const DRAFT = { draftId: 'draft-one', draftRevision: 1, draftOp: 'append' }
    const QUESTION = { questionToken: 'token', questionIndex: 0 }
    it.each<[string, Record<string, unknown>]>([
      ['of 7 digits', { ...PRESS, replyId: '0a1b2c3' }], ['of 9 digits', { ...PRESS, replyId: '0a1b2c3d4' }],
      ['in upper case', { ...PRESS, replyId: '0A1B2C3D' }], ['of letters that are no digit', { ...PRESS, replyId: 'w0000001' }],
      ['with a line end after it', { ...PRESS, replyId: '0a1b2c3d\n' }], ['that is a number', { ...PRESS, replyId: 12345678 }],
      ['that is a list', { ...PRESS, replyId: ['0a1b2c3d'] }], ['that is null', { ...PRESS, replyId: null }],
      ['that is false', { ...PRESS, replyId: false }], ['that is empty', { ...PRESS, replyId: '' }],
      ['with no agent', { replyId: '0a1b2c3d' }], ['with an empty agent', { ...PRESS, agentId: '' }],
      ['with an agent that is a number', { ...PRESS, agentId: 9 }],
      ['beside a command', { ...PRESS, cmd: 'research' }], ['beside an empty command', { ...PRESS, cmd: '' }],
      ['beside a selection', { ...PRESS, selectionId: 'sel', selectionRevision: 2 }], ['beside an empty selection', { ...PRESS, selectionId: '' }],
      ['beside a carried passage', { ...PRESS, carryId: 'quote' }], ['beside a malformed carried passage', { ...PRESS, carryId: 7 }],
      ['beside a form', { ...PRESS, ...FORM }], ['beside a form\'s id', { ...PRESS, formId: 'form-one' }],
      ['beside a form\'s revision', { ...PRESS, formRevision: 2 }],
      ['beside a search', { ...PRESS, ...SEARCH }], ['beside a search\'s id', { ...PRESS, searchId: 'sel' }],
      ['beside a search\'s revision', { ...PRESS, searchRevision: 2 }],
      ['beside a draft', { ...PRESS, ...DRAFT }], ['beside a draft\'s id', { ...PRESS, draftId: 'draft-one' }],
      ['beside a draft\'s revision', { ...PRESS, draftRevision: 1 }], ['beside a draft\'s op', { ...PRESS, draftOp: 'append' }],
      ['beside a question', { ...PRESS, ...QUESTION }], ['beside a question\'s token', { ...PRESS, questionToken: 'token' }],
      ['beside a question\'s index', { ...PRESS, questionIndex: 0 }],
      ['malformed beside a form', { ...PRESS, replyId: 7, ...FORM }],
      ['a quota id of 7 digits', { ...PRESS, replyId: 'u0a1b2c3' }],
      ['a quota id in upper case', { ...PRESS, replyId: 'U0A1B2C3D' }],
      ['another computer\'s row id of 7 digits', { ...PRESS, replyId: 'r0a1b2c3' }],
    ])('a replyId %s', async (_, begin) => {
      const purposes = { form: vi.fn(), selectPassage: vi.fn(async () => READ), canSpeakQuestion: vi.fn(() => true), route: vi.fn(), routeInWindow: vi.fn() }
      const { host, replyPin, sendReply, transcribe, voiceEnded, spoke, appFocus, lines } = desk(purposes)
      const { port, press } = await dial(host)
      const uploadId = press(begin)
      await settled()
      // The firmware drops a voice error that comes before the person lets go.
      expect(port.sent).toEqual([])
      port.say({ t: 'voice.end', uploadId })
      await settled()
      expect(port.sent).toEqual(error(uploadId, NOT_SENT))
      const agentId = typeof begin.agentId === 'string' ? begin.agentId : undefined
      expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'unlisted', agentId }]])
      for (const call of [replyPin, sendReply, transcribe, spoke, appFocus, host.sendTurn, ...Object.values(purposes)]) {
        expect(call).not.toHaveBeenCalled()
      }
      expect(lines).toContain(`cable: voice → error "${NOT_SENT}"`)
    })

    it.each(['Answered elsewhere.', 'Still sending.'])('a card the desk does not pin, in its words: %s', async (message) => {
      const { host, sendReply, transcribe, voiceEnded, spoke, appFocus } = desk({ replyPin: () => ({ ok: false, message }) })
      const { port, press } = await dial(host)
      const uploadId = press()
      await settled()
      expect(port.sent).toEqual([])
      port.say({ t: 'voice.end', uploadId })
      await settled()
      expect(port.sent.filter((m) => m.uploadId)).toEqual(error(uploadId, message))
      expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'unlisted', agentId: 'o9' }]])
      for (const call of [sendReply, transcribe, spoke, appFocus, host.sendTurn]) expect(call).not.toHaveBeenCalled()
    })

    // The frame that took its row may be lost, and the dial would hold a card that is gone, its buttons on, for good.
    it('a card the desk does not pin: the dial is told its rows first', async () => {
      const { host, state } = desk({ replyPin: () => ({ ok: false, message: 'Answered elsewhere.' }) })
      const { press, port, order, rows } = await dial(host)
      state.rows = []
      const uploadId = press()
      await settled()
      expect(order).toEqual([])
      port.say({ t: 'voice.end', uploadId })
      await settled()
      expect(order).toEqual(['needs', 'voice.error'])
      expect(rows()).toEqual([[]])
    })

    it('a card the desk does not pin: also when they are as it was last told, and rows that cannot be read cost it no answer', async () => {
      const { host, onFault } = desk({ replyPin: () => ({ ok: false, message: 'Still sending.' }) })
      const { said, order } = await dial(host)
      await said()
      expect(order).toEqual(['needs', 'voice.error'])
      host.needRows = () => { throw new Error('canary') }
      expect(await said()).toEqual(error('reply-2', 'Still sending.'))
      expect(onFault).not.toHaveBeenCalled()
    })

    it('a card, on a host that pins none', async () => {
      const { host, transcribe } = desk({ replyPin: undefined })
      const { said } = await dial(host)
      expect(await said()).toEqual(error('reply-1', NOT_SENT))
      for (const call of [transcribe, host.sendTurn]) expect(call).not.toHaveBeenCalled()
    })

    it('an abort before Done is a cancelled voice, and the next recording is a plain one', async () => {
      const { host, voiceEnded } = desk({ replyPin: () => ({ ok: false, message: 'Answered elsewhere.' }) })
      const { port, press, said } = await dial(host)
      port.say({ t: 'voice.abort', uploadId: press() })
      await settled()
      expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'cancelled', agentId: 'o9' }]])
      expect(await said({ agentId: 'a1' })).toMatchObject([{ t: 'voice.transcript', agentId: 'a2' }])
      expect(host.sendTurn).toHaveBeenCalledExactlyOnceWith('a2', WORDS, undefined, TELL)
    })
  })

  describe('a send', () => {
    it.each<[string, Partial<CableHost>, string]>([
      ['in an app the machine list names', { capsOf: () => 'svf', hostOf: () => 'ghostty' }, '(refused in Ghostty)'],
      ['with the window on its tab, which names none', {}, '(refused)'],
    ])('refused keeps the card, and no log line holds its words, %s', async (_, over, logged) => {
      const { host, sendReply, voiceEnded, spoke, lines } = desk(over)
      const { said, rows } = await dial(host)
      sendReply.mockResolvedValueOnce({ ok: false, message: 'secret-session is busy. Say it when it is done.' })
      expect(await said()).toEqual(error('reply-1', 'secret-session is busy. Say it when it is done.'))
      sendReply.mockResolvedValueOnce({ ok: false })
      expect(await said()).toEqual(error('reply-2', 'Could not reach that harness. Check its connection and try again.'))
      const refused = [{ outcome: 'failed', code: 'refused', agentId: 'o9' }]
      expect(voiceEnded.mock.calls).toEqual([refused, refused])
      expect(spoke).not.toHaveBeenCalled()
      expect(rows()).toEqual([])
      expect(lines.filter((line) => line.startsWith('cable: voice → '))).toEqual([`cable: voice → error ${logged}`, `cable: voice → error ${logged}`])
      expect(lines.filter((line) => /secret-session|Merge it|s-9|0a1b2c3d/.test(line))).toEqual([])
    })

    it.each<[string, NonNullable<CableHost['sendReply']>]>([
      ['rejects', async () => { throw new Error('canary') }], ['throws', () => { throw new Error('canary') }],
    ])('that %s keeps the card', async (_, sendReply) => {
      const { host, voiceEnded, spoke, onFault, lines } = desk({ sendReply })
      const { said, rows } = await dial(host)
      expect(await said()).toEqual(error('reply-1', 'Could not send. Check the terminal before trying again.'))
      expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'failed', code: 'send_failed', agentId: 'o9' }]])
      for (const call of [spoke, onFault]) expect(call).not.toHaveBeenCalled()
      expect(rows()).toEqual([])
      expect(lines.filter((line) => line.includes('canary'))).toEqual([])
    })

    it('not answered yet says nothing, and ends nothing', async () => {
      const answer = held<SendOutcome>()
      const { host, sendReply, voiceEnded, spoke } = desk()
      sendReply.mockReturnValueOnce(answer.value)
      const { said, rows } = await dial(host)
      expect(await said()).toEqual([])
      expect(sendReply).toHaveBeenCalledTimes(1)
      expect(voiceEnded).not.toHaveBeenCalled()
      expect(rows()).toEqual([])
      answer.give({ ok: true })
      await settled()
      expect(voiceEnded.mock.calls).toEqual([[expect.objectContaining({ outcome: 'sent', agentId: 'o9' })]])
      expect(spoke).not.toHaveBeenCalled()
      expect(rows()).toEqual([['0a1b2c3d']])
    })

    // The words are with the agent by then: a newer recording, or an abort, takes back only the answer.
    it.each([['a newer recording', { t: 'voice.begin', uploadId: 'newer', agentId: 'a1' }], ['an abort', { t: 'voice.abort', uploadId: 'reply-1' }]])(
      'that reached after %s takes its row, and is not answered', async (_, message) => {
        const answer = held<SendOutcome>()
        const { host, state, sendReply, voiceEnded } = desk()
        sendReply.mockReturnValueOnce(answer.value)
        const { port, said, rows } = await dial(host)
        await said()
        port.say(message)
        await settled()
        state.rows = []
        answer.give({ ok: true })
        await settled()
        expect(voiceEnded.mock.calls).toEqual([[expect.objectContaining({ outcome: 'sent', agentId: 'o9' })]])
        expect(rows()).toEqual([[]])
        expect(port.sent.filter((m) => m.uploadId)).toEqual([])
      })

    it('that reached once the dial was unplugged costs nothing', async () => {
      const answer = held<SendOutcome>()
      const { host, sendReply, voiceEnded, onFault } = desk()
      sendReply.mockReturnValueOnce(answer.value)
      const { port, said } = await dial(host)
      await said()
      await port.close()
      answer.give({ ok: true })
      await settled()
      expect(voiceEnded.mock.calls).toEqual([[expect.objectContaining({ outcome: 'sent', agentId: 'o9' })]])
      expect(onFault).not.toHaveBeenCalled()
      expect(port.sent).toEqual([])
    })

    it.each<[string, (port: LoopbackPort) => unknown]>([
      ['aborted', (port) => port.say({ t: 'voice.abort', uploadId: 'reply-1' })],
      ['replaced by a newer recording', (port) => port.say({ t: 'voice.begin', uploadId: 'newer', agentId: 'a1' })],
      ['unplugged', (port) => port.close()],
    ])('is not made of a recording %s while it was transcribed', async (_, end) => {
      const words = held<string>()
      const { host, transcribe, sendReply, voiceEnded, spoke } = desk()
      transcribe.mockReturnValueOnce(words.value.then(transcription))
      const { port, said, rows } = await dial(host)
      await said()
      expect(transcribe).toHaveBeenCalledTimes(1)
      end(port)
      words.give(WORDS)
      await settled()
      for (const call of [sendReply, host.sendTurn, spoke]) expect(call).not.toHaveBeenCalled()
      expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'cancelled', agentId: 'o9' }]])
      expect(port.sent.filter((m) => m.uploadId)).toEqual([])
      expect(rows()).toEqual([])
    })
  })

  describe('reviewed first', () => {
    it('is a draft to the pin\'s agent by its name, and its Send goes by the pin, once', async () => {
      const { host, replyPin, sendReply, voiceEnded, spoke } = desk()
      const { said, draft, rows } = await dial(host)
      const now = Date.now()
      const [page] = await said(PRESS, { review: true })
      expect(page).toEqual({ t: 'voice.draft', ok: true, active: true, id: expect.any(String), revision: 1, agentId: 'o9', name: NAME,
        context: '', text: WORDS, position: 1, total: 1, canUndo: false, canSend: true, locked: false, uploadId: 'reply-1' })
      expect(sendReply).not.toHaveBeenCalled()
      expect(rows()).toEqual([])
      replyPin.mockReturnValue({ ok: false, message: 'Answered elsewhere.' })
      expect(await draft(page, 'send')).toMatchObject({ t: 'draft.state', ok: true, sent: true })
      expect(await draft(page, 'send')).toMatchObject({ t: 'draft.state', ok: true, sent: true })
      expect(sendReply.mock.calls).toEqual([[PIN, WORDS, TELL]])
      expect(replyPin).toHaveBeenCalledTimes(1)
      expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'other' }], [{ outcome: 'draft_sent', agentId: 'o9', since: now, card: true }]])
      for (const call of [host.sendTurn, spoke]) expect(call).not.toHaveBeenCalled()
    })

    it('tells the dial its rows before its answer, which waits for a push under way', async () => {
      const { host } = desk()
      const { session, said, draft, order, rows } = await dial(host)
      const [page] = await said(PRESS, { review: true })
      order.length = 0
      const pushed = heldPush(session, host)
      await draft(page, 'send')
      expect(order).toEqual([])
      await pushed.end()
      expect(order.slice(-3)).toEqual(['machines.end', 'needs', 'draft.state'])
      expect(rows()).toEqual([[]])
    })

    it('sends its words as they were edited', async () => {
      const { host, sendReply, transcribe } = desk()
      const { said, draft } = await dial(host)
      const [page] = await said(PRESS, { review: true })
      transcribe.mockResolvedValue(transcription('Keep the tests.'))
      const [edited] = await said({ draftId: page.id, draftRevision: page.revision, draftOp: 'append' })
      await draft(edited, 'send')
      expect(sendReply.mock.calls).toEqual([[PIN, `${WORDS}\n\nKeep the tests.`, TELL]])
    })

    it('keeps the card at Discard', async () => {
      const { host, sendReply, voiceEnded, spoke } = desk()
      const { said, draft, rows } = await dial(host)
      const [page] = await said(PRESS, { review: true })
      expect(page).toMatchObject({ t: 'voice.draft', agentId: 'o9' })
      expect(await draft(page, 'discard')).toMatchObject({ t: 'draft.state', ok: true, active: false })
      for (const call of [sendReply, host.sendTurn, spoke]) expect(call).not.toHaveBeenCalled()
      expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'other' }]])
      expect(rows()).toEqual([])
    })

    it.each<[string, NonNullable<CableHost['sendReply']>, string]>([
      ['refused', async () => ({ ok: false, message: 'Still sending.' }), 'Still sending.'],
      ['refused with no sentence', async () => ({ ok: false }), 'Could not reach that harness. Check its connection.'],
      ['thrown', async () => { throw new Error('canary') }, 'Could not confirm sending. Check the terminal before retrying.'],
    ])('keeps the card at a Send %s', async (_, sendReply, message) => {
      const { host, voiceEnded, spoke } = desk({ sendReply })
      const { said, draft, rows } = await dial(host)
      const [page] = await said(PRESS, { review: true })
      expect(await draft(page, 'send')).toMatchObject({ t: 'draft.state', ok: false, error: message })
      expect(voiceEnded.mock.calls).toEqual([[{ outcome: 'other' }]])
      expect(spoke).not.toHaveBeenCalled()
      expect(rows()).toEqual([])
    })

    it('opens no draft of a card the desk does not pin', async () => {
      const { host, transcribe } = desk({ replyPin: () => ({ ok: false, message: 'Still sending.' }) })
      const { said } = await dial(host)
      expect(await said(PRESS, { review: true })).toEqual(error('reply-1', 'Still sending.'))
      expect(transcribe).not.toHaveBeenCalled()
    })
  })

  describe('the dial is told its rows first', () => {
    it('after the count and before its transcript', async () => {
      const { host, voiceEnded } = desk()
      const { said, order, rows } = await dial(host)
      voiceEnded.mockImplementation(({ outcome }: { outcome: string }) => { order.push(outcome) })
      await said()
      expect(order).toEqual(['sent', 'needs', 'voice.transcript'])
      expect(rows()).toEqual([[]])
    })

    it('also when they are as it was last told', async () => {
      const { host } = desk({ sendReply: async () => ({ ok: true }) })
      const { said, order } = await dial(host)
      await said()
      expect(order).toEqual(['needs', 'voice.transcript'])
    })

    it('in the push chain\'s turn: behind a push under way, which the transcript waits for', async () => {
      const { host } = desk()
      const { session, said, order } = await dial(host)
      const pushed = heldPush(session, host)
      await said()
      expect(order).toEqual([])
      await pushed.end()
      expect(order.slice(-3)).toEqual(['machines.end', 'needs', 'voice.transcript'])
    })

    it.each([['first', 0], ['second', 1]])('on both dials, pressed on the %s', async (_, pressed) => {
      const { host, state, sendReply } = desk()
      state.rows = [row(PIN), row(OTHER)]
      const dials = [await dial(host), await dial(host, { ...NEEDS, mac: 'cc:dd' })]
      // The desk says its change to every dial that holds the rows, a microtask later.
      const reached = sendReply.getMockImplementation()!
      sendReply.mockImplementation(async (pin, words) => {
        const sent = await reached(pin, words)
        queueMicrotask(() => { for (const { session } of dials) void session.syncNeeds() })
        return sent
      })
      const here = dials[pressed], other = dials[1 - pressed]
      expect(await here.said()).toEqual(transcript('reply-1'))
      expect(here.order[0]).toBe('needs')
      expect(here.order.filter((t) => t !== 'needs')).toEqual(['voice.transcript'])
      expect(here.order.at(-1)).toBe('voice.transcript')
      expect(new Set(here.rows().map(String))).toEqual(new Set(['1b2c3d4e']))
      expect(other.order).toEqual(['needs'])
      expect(other.rows()).toEqual([['1b2c3d4e']])
    })

    it('on each of two dials that answer a card of their own', async () => {
      const { host, state, replyPin, sendReply } = desk()
      state.rows = [row(PIN), row(OTHER)]
      replyPin.mockImplementation((id) => ({ ok: true, pin: id === PIN.id ? PIN : OTHER, name: NAME }))
      const one = await dial(host), two = await dial(host, { ...NEEDS, mac: 'cc:dd' })
      const uploads = [one.press(), two.press({ agentId: 'a2', replyId: '1b2c3d4e' })]
      one.port.say({ t: 'voice.end', uploadId: uploads[0] })
      two.port.say({ t: 'voice.end', uploadId: uploads[1] })
      await settled()
      expect(sendReply.mock.calls).toEqual([[PIN, WORDS, TELL], [OTHER, WORDS, TELL]])
      for (const { order } of [one, two]) expect(order).toEqual(['needs', 'voice.transcript'])
      expect(one.port.sent.at(-1)).toMatchObject({ t: 'voice.transcript', agentId: 'o9' })
      expect(two.port.sent.at(-1)).toMatchObject({ t: 'voice.transcript', agentId: 'a2' })
    })

    // Its words reached the agent: a person told that they did not would say them again.
    it('rows that cannot be read cost it no answer, a voice\'s or a draft\'s', async () => {
      const { host, lines, onFault } = desk()
      const { said, draft, rows } = await dial(host)
      host.needRows = () => { throw new Error('canary') }
      expect(await said()).toEqual(transcript('reply-1'))
      const [page] = await said(PRESS, { review: true })
      expect(await draft(page, 'send')).toMatchObject({ t: 'draft.state', ok: true, sent: true })
      expect(rows()).toEqual([])
      expect(onFault).not.toHaveBeenCalled()
      expect(lines.filter((line) => line.startsWith('cable: needs not sent'))).toHaveLength(2)
      expect(lines.filter((line) => line.includes('canary'))).toEqual([])
    })
  })

  // Words from the agent's face take its card with them (cable/notices.ts `prompted`), and its rows and the answer agree.
  describe('plain words that reached an agent: the dial is told its rows before its answer', () => {
    /** A dial whose words, to the agent the window has selected, take its one card's row as the host is told of them. */
    async function talking(over: Partial<CableHost> = {}, says?: Record<string, unknown>) {
      const d = desk(over)
      d.state.rows = [row(OTHER)]
      const c = await dial(d.host, says)
      d.voiceEnded.mockImplementation(({ outcome }: { outcome: string }) => { c.order.push(outcome) })
      d.spoke.mockImplementation((agentId: string) => {
        d.state.rows = d.state.rows.filter((held) => held.agentId !== agentId)
        c.order.push('spoke')
      })
      return { ...d, ...c }
    }
    type Talk = Awaited<ReturnType<typeof talking>>
    const draftSent = async ({ said, draft, order }: Talk) => {
      const [page] = await said({ agentId: 'a2' }, { review: true })
      order.length = 0
      await draft(page, 'send')
    }
    const PLACES: Array<[string, Partial<CableHost>, (talk: Talk) => Promise<unknown>, string, string]> = [
      ['a voice', {}, ({ said }) => said({ agentId: 'a2' }), 'sent', 'voice.transcript'],
      ['a draft\'s Send', {}, draftSent, 'draft_sent', 'draft.state'],
      ['the window\'s route', { routeInWindow: async () => ({ t: 'sent', agentId: 'a2' }) }, ({ said }) => said({}), 'sent', 'voice.transcript'],
    ]

    it.each(PLACES)('%s', async (_, over, speak, counted, answer) => {
      const talk = await talking(over)
      await speak(talk)
      expect(talk.spoke.mock.calls).toEqual([['a2']])
      expect(talk.order).toEqual([counted, 'spoke', 'needs', answer])
      expect(talk.rows()).toEqual([[]])
    })

    it.each(PLACES)('%s: behind a push under way, which its answer waits for', async (_, over, speak, counted, answer) => {
      const talk = await talking(over)
      const pushed = heldPush(talk.session, talk.host)
      await speak(talk)
      expect(talk.order).toEqual([counted, 'spoke'])
      await pushed.end()
      expect(talk.order.slice(-3)).toEqual(['machines.end', 'needs', answer])
    })

    it.each(PLACES)('%s that takes no row says none', async (_, over, speak, counted, answer) => {
      const talk = await talking(over)
      talk.spoke.mockImplementation(() => { talk.order.push('spoke') })
      await speak(talk)
      expect(talk.order).toEqual([counted, 'spoke', answer])
    })

    it.each(PLACES)('%s: rows that cannot be read cost it no answer', async (_, over, speak, counted, answer) => {
      const talk = await talking(over)
      talk.host.needRows = () => { throw new Error('canary') }
      await speak(talk)
      expect(talk.order).toEqual([counted, 'spoke', answer])
      expect(talk.onFault).not.toHaveBeenCalled()
      expect(talk.lines.filter((line) => line.startsWith('cable: needs not sent'))).toHaveLength(1)
    })

    // Its answer waits for nothing it did not wait for before.
    it.each(PLACES)('%s of a dial that does not say needs reads no row and waits for no push', async (_, over, speak, counted, answer) => {
      const needRows = vi.fn(() => [])
      const talk = await talking({ ...over, needRows }, ROUND)
      const pushed = heldPush(talk.session, talk.host)
      await speak(talk)
      expect(talk.order).toEqual([counted, 'spoke', answer])
      expect(needRows).not.toHaveBeenCalled()
      await pushed.end()
    })
  })

  // Its other button asks the agent back, and the host says whether one was sent: these are the frame and its one answer,
  // whatever the host says, which is no to every one while Clarify is off.
  describe('Clarify on a card', () => {
    const CARD = '0a1b2c3d'
    const NOT_OK = { ok: false, message: NOT_SENT }
    const COULD_NOT = { ok: false, message: 'Could not send. Check the terminal before trying again.' }
    const result = (requestId: unknown, over: Record<string, unknown> = { ok: true }) => ({ t: 'clarify.result', id: CARD, requestId, ...over })
    /** A greeted dial, its presses of Clarify and what it was answered. */
    async function pressing(host: CableHost, says?: Record<string, unknown>) {
      const c = await dial(host, says)
      const press = async (requestId: unknown, id: unknown = CARD) => {
        c.port.say({ t: 'clarify', id, requestId })
        await settled()
      }
      const answers = () => c.port.sent.filter((m) => m.t === 'clarify.result')
      return { ...c, press, answers }
    }
    /** The monotonic clock and the session's ticks, [ms] on. */
    const later = async (ms: number) => {
      vi.advanceTimersByTime(ms)
      await settled()
    }

    it('names the card to the host and nothing else, and its answer follows the rows without it', async () => {
      const { host, clarify, replyPin, sendReply, transcribe, voiceEnded, spoke, appFocus } = desk({ route: vi.fn() })
      const { press, answers, order, rows } = await pressing(host)
      await press('press-1')
      expect(clarify.mock.calls).toEqual([[CARD, TELL]])
      expect(answers()).toEqual([result('press-1')])
      expect(order).toEqual(['needs', 'clarify.result'])
      expect(rows()).toEqual([[]])
      // It is no voice, no tap and no turn of the dial, and it goes by no door of those.
      for (const other of [replyPin, sendReply, transcribe, voiceEnded, spoke, appFocus, host.sendTurn, host.openAgent, host.focus, host.route]) {
        expect(other).not.toHaveBeenCalled()
      }
    })

    it('is answered in the push chain\'s turn: behind a push under way', async () => {
      const { host } = desk()
      const { session, press, order } = await pressing(host)
      const pushed = heldPush(session, host)
      await press('press-1')
      expect(order).toEqual([])
      await pushed.end()
      expect(order.slice(-3)).toEqual(['machines.end', 'needs', 'clarify.result'])
    })

    it('takes its row from both dials, and the other\'s press is told as the host says', async () => {
      const { host, state, clarify } = desk()
      state.rows = [row(PIN), row(OTHER)]
      const [here, other] = [await pressing(host), await pressing(host, { ...NEEDS, mac: 'cc:dd' })]
      const reached = clarify.getMockImplementation()!
      clarify.mockImplementationOnce(async (id) => {
        const sent = await reached(id)
        // The desk says its change to every dial that holds the rows, a microtask later.
        queueMicrotask(() => { for (const { session } of [here, other]) void session.syncNeeds() })
        return sent
      }).mockImplementation(async () => ({ ok: false, message: 'Answered elsewhere.' }))
      await here.press('press-1')
      expect(other.order).toEqual(['needs'])
      expect(other.rows()).toEqual([[OTHER.id]])
      // Two dials may draw the same request id, and each dial has a second of its own.
      await other.press('press-1')
      expect(here.answers()).toEqual([result('press-1')])
      expect(other.answers()).toEqual([result('press-1', { ok: false, message: 'Answered elsewhere.' })])
      expect(clarify).toHaveBeenCalledTimes(2)
    })

    it.each<[string, SendOutcome, string]>([
      ['in its words', { ok: false, message: 'Still sending.' }, 'Still sending.'],
      ['in no words', { ok: false, machine: 'Mac', reason: 'it runs outside Harness' }, NOT_SENT],
      ['in empty words', { ok: false, message: '' }, NOT_SENT],
      ['in more than a page\'s line holds', { ok: false, message: 'é'.repeat(100) }, 'é'.repeat(59)],
    ])('that the host refuses keeps the row, and is told %s', async (_, refusal, message) => {
      const { host, clarify } = desk()
      clarify.mockResolvedValueOnce(refusal)
      const { press, answers, order, rows } = await pressing(host)
      await press('press-1')
      expect(answers()).toEqual([result('press-1', { ok: false, message })])
      expect(Buffer.byteLength(message)).toBeLessThanOrEqual(119)
      // Its rows first, also unchanged: the frame that took a card may be lost, and the dial would hold one that is gone.
      expect(order).toEqual(['needs', 'clarify.result'])
      expect(rows()).toEqual([[CARD]])
    })

    it('that the host refuses, of a card whose last frame was lost, takes its row before its answer', async () => {
      const { host, state, clarify } = desk()
      clarify.mockResolvedValueOnce({ ok: false, message: 'Answered elsewhere.' })
      const { press, order, rows } = await pressing(host)
      state.rows = []
      await press('press-1')
      expect(order).toEqual(['needs', 'clarify.result'])
      expect(rows()).toEqual([[]])
    })

    it.each<[string, NonNullable<CableHost['clarify']>]>([
      ['rejects', async () => { throw new Error('canary') }], ['throws', () => { throw new Error('canary') }],
    ])('whose host %s is told it may have gone, and is no fault', async (_, clarify) => {
      const { host, onFault, lines } = desk({ clarify })
      const { press, answers, rows } = await pressing(host)
      await press('press-1')
      expect(answers()).toEqual([result('press-1', COULD_NOT)])
      expect(rows()).toEqual([])
      expect(onFault).not.toHaveBeenCalled()
      expect(lines.filter((line) => line.includes('canary'))).toEqual([])
    })

    it('is not sent on a host that has none', async () => {
      const { host } = desk({ clarify: undefined })
      const { press, answers } = await pressing(host)
      await press('press-1')
      expect(answers()).toEqual([result('press-1', NOT_OK)])
    })

    it.each<[string, unknown, string]>([
      ['of 7 digits', '0a1b2c3', '0a1b2c3'], ['of 9 digits', '0a1b2c3d4', '0a1b2c3d4'], ['in upper case', '0A1B2C3D', '0A1B2C3D'],
      ['of a wait\'s row', 'w0000001', 'w0000001'], ['with a line end after it', '0a1b2c3d\n', '0a1b2c3d'],
      ['longer than a row\'s', 'x'.repeat(200), 'x'.repeat(15)], ['that is empty', '', ''],
      ['that is a number', 12345678, ''], ['that is a list', [CARD], ''], ['that is null', null, ''], ['that is none', undefined, ''],
    ])('with an id %s is refused unasked, and named as it can be', async (_, id, named) => {
      const { host, clarify } = desk()
      const { port, answers, rows } = await pressing(host)
      port.say({ t: 'clarify', requestId: 'press-1', ...(id !== undefined && { id }) })
      await settled()
      expect(answers()).toEqual([result('press-1', { ...NOT_OK, id: named })])
      expect(rows()).toEqual([])
      expect(clarify).not.toHaveBeenCalled()
    })

    it.each<[string, unknown]>([
      ['none', undefined], ['empty', ''], ['of 24 bytes', 'r'.repeat(24)], ['of 24 bytes in fewer letters', 'é'.repeat(12)],
      ['a number', 7], ['a list', ['press-1']], ['null', null],
    ])('whose request id cannot be read, %s, is neither answered nor asked', async (_, requestId) => {
      const { host, clarify } = desk()
      const { port, press } = await pressing(host)
      await press(requestId)
      expect(port.sent).toEqual([])
      expect(clarify).not.toHaveBeenCalled()
    })

    it.each([['1 byte', 'r'], ['23 bytes', 'r'.repeat(23)], ['23 bytes of fewer letters', `${'é'.repeat(11)}r`]])(
      'whose request id is %s is answered by it', async (_, requestId) => {
        const { host } = desk()
        const { press, answers } = await pressing(host)
        await press(requestId)
        expect(answers()).toEqual([result(requestId)])
      })

    describe('is asked of the host at most once a second a dial', () => {
      it('a second within 1 s of the last is refused unasked, whichever card it names', async () => {
        const { host, clarify } = desk()
        const { press, answers } = await pressing(host)
        await press('press-1')
        await later(999)
        await press('press-2', OTHER.id)
        await later(1)
        await press('press-3', OTHER.id)
        expect(answers()).toEqual([result('press-1'), result('press-2', { ...NOT_OK, id: OTHER.id }), result('press-3', { ok: true, id: OTHER.id })])
        expect(clarify.mock.calls).toEqual([[CARD, TELL], [OTHER.id, TELL]])
      })

      // One pressed fast would otherwise be refused for as long as it is pressed.
      it('one refused for that, or malformed, holds no second back', async () => {
        const { host, clarify } = desk()
        const { press } = await pressing(host)
        await press('press-0', 'w0000001')
        await press('press-1')
        await later(600)
        await press('press-2')
        await later(400)
        await press('press-3')
        expect(clarify).toHaveBeenCalledTimes(2)
      })

      it('is by the monotonic clock: a wall clock set back holds none', async () => {
        const { host, clarify } = desk()
        const { press } = await pressing(host)
        await press('press-1')
        vi.setSystemTime(Date.now() - 3_600_000)
        await later(1_000)
        await press('press-2')
        expect(clarify).toHaveBeenCalledTimes(2)
      })
    })

    describe('sent again under its request id gets the first one\'s answer, and asks nothing', () => {
      it('while the first is on its way: both are answered once it is', async () => {
        const answer = held<SendOutcome>()
        const { host, state, clarify } = desk()
        clarify.mockReturnValueOnce(answer.value)
        const { press, answers, order, rows } = await pressing(host)
        await press('press-1')
        await press('press-1')
        await later(5_000)
        await press('press-1')
        expect(answers()).toEqual([])
        state.rows = []
        order.length = 0
        answer.give({ ok: true })
        await settled()
        expect(clarify).toHaveBeenCalledTimes(1)
        expect(answers()).toEqual([result('press-1'), result('press-1'), result('press-1')])
        expect(order).toEqual(['needs', 'clarify.result', 'clarify.result', 'clarify.result'])
        expect(rows().at(-1)).toEqual([])
      })

      it.each<[string, SendOutcome, Record<string, unknown>]>([
        ['reached', { ok: true }, { ok: true }], ['refused', { ok: false, message: 'Still sending.' }, { ok: false, message: 'Still sending.' }],
      ])('once the first %s, also naming another card', async (_, outcome, told) => {
        const { host, clarify } = desk()
        clarify.mockResolvedValueOnce(outcome)
        const { press, answers } = await pressing(host)
        await press('press-1')
        await press('press-1')
        await later(5_000)
        await press('press-1', OTHER.id)
        expect(clarify).toHaveBeenCalledTimes(1)
        expect(answers()).toEqual([result('press-1', told), result('press-1', told), result('press-1', told)])
      })

      it('also of one refused unasked: the person was told it was not sent', async () => {
        const { host, clarify } = desk()
        const { press, answers } = await pressing(host)
        await press('press-1')
        await press('press-2', OTHER.id)
        await later(2_000)
        await press('press-2', OTHER.id)
        expect(clarify.mock.calls).toEqual([[CARD, TELL]])
        const refused = result('press-2', { ...NOT_OK, id: OTHER.id })
        expect(answers().slice(1)).toEqual([refused, refused])
      })

      it('of the 16 newest', async () => {
        const { host, clarify } = desk()
        clarify.mockImplementation(async () => ({ ok: false, message: 'Answered elsewhere.' }))
        const { press } = await pressing(host)
        for (let n = 0; n < 17; n += 1) {
          await press(`press-${n}`)
          await later(1_000)
        }
        await press('press-1')
        expect(clarify).toHaveBeenCalledTimes(17)
        await press('press-0')
        expect(clarify).toHaveBeenCalledTimes(18)
      })
    })

    it('on its way as the dial is unplugged costs nothing, and no later port is answered, and its app comes forward', async () => {
      const answer = held<ClarifyOutcome>()
      const { host, clarify, bringAgent, onFault } = desk()
      clarify.mockReturnValueOnce(answer.value)
      const ports: LoopbackPort[] = []
      const session = new CableSession(host, tmpLog(), async (onData, onClosed) => {
        ports.push(new LoopbackPort(onData, onClosed))
        return ports.at(-1)!
      })
      onTestFinished(() => session.stop())
      session.start()
      await settled()
      ports[0].say(NEEDS)
      await settled()
      ports[0].say({ t: 'clarify', id: CARD, requestId: 'press-1' })
      await settled()
      expect(clarify).toHaveBeenCalledTimes(1)
      await ports[0].close()
      for (let n = 0; n < 5; n += 1) await later(1_000)
      ports[1].say(NEEDS)
      await settled()
      expect(bringAgent).not.toHaveBeenCalled()
      answer.give({ ok: true, agentId: PIN.agentId })
      await settled()
      for (const { sent } of ports) expect(sent.filter((m) => m.t === 'clarify.result')).toEqual([])
      expect(bringAgent.mock.calls).toEqual([[PIN.agentId]])
      expect(onFault).not.toHaveBeenCalled()
      // Asked for there under its request id, it is told what became of it.
      ports[1].say({ t: 'clarify', id: CARD, requestId: 'press-1' })
      await settled()
      expect(ports[1].sent.filter((m) => m.t === 'clarify.result')).toEqual([result('press-1')])
      expect(clarify).toHaveBeenCalledTimes(1)
      expect(bringAgent).toHaveBeenCalledTimes(1)
    })

    // Diego, 2026-12-01: the agent asks again in its own app, so that app comes forward, by the open a tap runs and with
    // nothing else a tap does.
    describe('brings its agent\'s app forward once it was sent', () => {
      const AGENT = PIN.agentId
      const opens = (lines: string[]) => lines.filter((line) => line.startsWith('cable: clarify open'))
      const moving = () => ({ pickApp: vi.fn(() => 'switched' as const), turned: vi.fn(), swipeEnded: vi.fn(), appOf: vi.fn(() => 'ghostty') })

      it('after its rows and its answer, once, and moves no dial: not its own, and not a Pro\'s beside it', async () => {
        const doors = moving()
        const { host, bringAgent, lines } = desk(doors)
        const [here, pro] = [await pressing(host), await pressing(host, { ...PRO, t: 'hello', product: 'harness', mac: 'cc:dd', proto: 3 })]
        for (const { session } of [here, pro]) session.recordFocus('a1')
        const order = here.order
        bringAgent.mockImplementation(async () => {
          order.push('bringAgent')
          return true
        })
        await here.press('press-1')
        expect(order).toEqual(['needs', 'clarify.result', 'bringAgent'])
        await later(1_000)
        expect(bringAgent.mock.calls).toEqual([[AGENT]])
        expect(here.answers()).toEqual([result('press-1')])
        expect(opens(lines)).toEqual(['cable: clarify open → ok'])
        for (const door of [host.openAgent, host.focus, ...Object.values(doors)]) expect(door).not.toHaveBeenCalled()
        for (const { session, port } of [here, pro]) {
          expect(session.focusRecorded()).toBe('a1')
          expect(port.sent.filter(({ t }) => /^(?:focus|agents|apps)/.test(String(t)))).toEqual([])
        }
      })

      it.each<[string, NonNullable<CableHost['bringAgent']>, string]>([
        ['comes', async () => true, 'ok'], ['does not come', async () => false, 'not opened'],
        ['is replaced by a later open', async () => 'superseded', 'superseded'],
        ['cannot be opened', async () => { throw new Error('canary') }, 'failed · Error'],
        ['breaks at once', () => { throw new Error('canary') }, 'failed · Error'],
      ])('when it %s, says so on one log line and changes nothing', async (_, open, word) => {
        const { host, bringAgent, lines, onFault } = desk()
        bringAgent.mockImplementation(open)
        const { press, answers, order, rows } = await pressing(host)
        await press('press-1')
        expect(answers()).toEqual([result('press-1')])
        expect(order).toEqual(['needs', 'clarify.result'])
        expect(rows()).toEqual([[]])
        expect(opens(lines)).toEqual([`cable: clarify open → ${word}`])
        expect(onFault).not.toHaveBeenCalled()
        expect(lines.filter((line) => line.includes('canary') || line.includes(AGENT))).toEqual([])
      })

      it('and one that never comes holds no later frame', async () => {
        const { host, state, clarify, bringAgent, lines } = desk()
        bringAgent.mockImplementation(() => new Promise(() => {}))
        const { session, press, answers, rows } = await pressing(host)
        await press('press-1')
        await later(1_000)
        clarify.mockResolvedValueOnce({ ok: false, message: 'Still sending.' })
        await press('press-2')
        state.rows = [row(OTHER)]
        await session.syncNeeds()
        expect(answers()).toEqual([result('press-1'), result('press-2', { ok: false, message: 'Still sending.' })])
        expect(rows().at(-1)).toEqual([OTHER.id])
        expect(opens(lines)).toEqual([])
      })

      it('once a press: its resends, on its way and after, open nothing', async () => {
        const answer = held<ClarifyOutcome>()
        const { host, clarify, bringAgent } = desk()
        clarify.mockReturnValueOnce(answer.value)
        const { press, answers } = await pressing(host)
        await press('press-1')
        await press('press-1')
        expect(bringAgent).not.toHaveBeenCalled()
        answer.give({ ok: true, agentId: AGENT })
        await settled()
        await press('press-1')
        await later(5_000)
        await press('press-1', OTHER.id)
        expect(answers()).toEqual(Array(4).fill(result('press-1')))
        expect(bringAgent.mock.calls).toEqual([[AGENT]])
      })

      it('for the dial it was sent from: the other, told it was answered elsewhere, opens nothing', async () => {
        const { host, clarify, bringAgent } = desk()
        const [here, other] = [await pressing(host), await pressing(host, { ...NEEDS, mac: 'cc:dd' })]
        await here.press('press-1')
        clarify.mockResolvedValueOnce({ ok: false, message: 'Answered elsewhere.' })
        await other.press('press-1')
        expect(other.answers()).toEqual([result('press-1', { ok: false, message: 'Answered elsewhere.' })])
        expect(bringAgent).toHaveBeenCalledTimes(1)
      })

      // Off, every press is refused so: `Not sent. Try again.`.
      it.each<[string, NonNullable<CableHost['clarify']> | undefined]>([
        ['the host refuses, as it does while Clarify is off', async () => ({ ok: false, message: NOT_SENT })],
        ['it may have gone', async () => { throw new Error('broken') }],
        ['the host sent it to an agent it does not name', async () => ({ ok: true })],
        ['the host has none', undefined],
      ])('but not when %s', async (_, clarify) => {
        const { host, bringAgent, lines } = desk({ clarify })
        const { press, answers } = await pressing(host)
        await press('press-1')
        await press('press-0', 'w0000001')
        expect(answers()).toHaveLength(2)
        expect(bringAgent).not.toHaveBeenCalled()
        expect(opens(lines)).toEqual([])
      })

      it('also when the answer could not be written', async () => {
        const { host, bringAgent } = desk()
        const { port, press, answers } = await pressing(host)
        const write = port.write.bind(port)
        port.write = async (bytes) => {
          if (Buffer.from(bytes).includes('clarify.result')) throw new Error('gone')
          await write(bytes)
        }
        await press('press-1')
        expect(answers()).toEqual([])
        expect(port.closedWith).toBe('write failed')
        expect(bringAgent.mock.calls).toEqual([[AGENT]])
      })

      it('and on a host that opens none, nothing', async () => {
        const { host, lines, onFault } = desk({ bringAgent: undefined })
        const { press, answers } = await pressing(host)
        await press('press-1')
        expect(answers()).toEqual([result('press-1')])
        expect(opens(lines)).toEqual([])
        expect(onFault).not.toHaveBeenCalled()
      })
    })

    it('rows that cannot be read cost it no answer', async () => {
      const { host, lines, onFault } = desk()
      const { press, answers } = await pressing(host)
      host.needRows = () => { throw new Error('canary') }
      await press('press-1')
      expect(answers()).toEqual([result('press-1')])
      expect(onFault).not.toHaveBeenCalled()
      expect(lines.filter((line) => line.startsWith('cable: needs not sent'))).toHaveLength(1)
      expect(lines.filter((line) => line.includes('canary'))).toEqual([])
    })

    it('is logged in fixed words: no id, no request and no words of its agent\'s', async () => {
      const { host, clarify, lines } = desk()
      const { press } = await pressing(host)
      lines.length = 0
      await press('press-1')
      await later(1_000)
      clarify.mockResolvedValueOnce({ ok: false, message: 'secret-session is busy. Say it when it is done.' })
      await press('press-2')
      await later(1_000)
      clarify.mockRejectedValueOnce(new Error('secret-session'))
      await press('press-3')
      // One the host is not asked about says nothing: a dial that floods would fill the log.
      await press('press-4')
      await press('press-5', 'w0000001')
      expect(lines.filter((line) => line.includes('clarify'))).toEqual(
        ['cable: clarify → sent', 'cable: clarify open → ok', 'cable: clarify → refused', 'cable: clarify → failed · Error'])
      expect(lines.filter((line) => /secret-session|Merge it|s-9|0a1b2c3d|press-/.test(line))).toEqual([])
    })

    it('leaves a recording under way as it is', async () => {
      const { host, sendReply, voiceEnded } = desk({ clarify: async () => ({ ok: false, message: 'Still sending.' }) })
      const { port, press, answers } = await pressing(host)
      const uploadId = 'take-1'
      port.say({ t: 'voice.begin', uploadId, ...PRESS })
      for (const frame of heardClip()) port.pcm(frame)
      await press('press-1')
      expect(answers()).toEqual([result('press-1', { ok: false, message: 'Still sending.' })])
      expect(voiceEnded).not.toHaveBeenCalled()
      port.say({ t: 'voice.end', uploadId })
      await settled()
      expect(sendReply.mock.calls).toEqual([[PIN, WORDS, TELL]])
      expect(port.sent.filter((m) => m.uploadId)).toEqual(transcript(uploadId))
    })
  })

  // Recorded from the commit before the purpose (d77d8d7006): every frame a dial was sent, what its host was asked and every
  // answer logged, in their order, over one script of each kind of voice, the window's selection on a2 throughout.
  describe('a voice with no replyId is what it was', () => {
    async function script(says: Record<string, unknown>): Promise<string[]> {
      vi.useFakeTimers({ toFake: ['Date', 'performance', 'setInterval', 'clearInterval'], now: 1_700_000_060_000 })
      onTestFinished(() => { vi.useRealTimers() })
      const told: string[] = []
      const heard = (name: string, ...args: unknown[]) => { told.push(`${name} ${args.map((arg) => JSON.stringify(arg)).join(' ')}`) }
      let words = WORDS
      let routed: WindowRoute = { t: 'unavailable' }
      let sent: () => Promise<void | SendOutcome> = async () => {}
      const { session, port } = await connect(makeHost({
        appFocus: () => ({ machineId: 'mac-local', agentId: 'a2' }),
        capsOf: (id) => (id === 'o1' ? 's' : undefined), hostOf: (id) => (id.startsWith('o') ? 'orca' : undefined),
        voiceRefusal: (id) => (id === 'o2' ? 'Restart Claude Code for voice.' : undefined),
        canSpeakQuestion: () => true, needRows: () => [],
        listAgents: async () => [...AGENTS, { id: 'o3', name: 'Orca agent', engine: 'claude' }],
        transcribe: async () => { told.push('transcribe'); return transcription(words) },
        route: async (text) => { heard('route', text); return { agentId: 'a1', confidence: 0.9, reason: 'name matched' } },
        routeInWindow: async (text) => { heard('routeInWindow', text); return routed },
        form: async (c) => { heard('form', c.op); return { ok: true, active: true, canQuery: true, queryId: c.queryId, revision: 2 } },
        selectPassage: async (c) => { heard('selectPassage', c.op); return c.op === 'search' ? { ...READ, query: c.query, match: 0, matches: 0 } : READ },
        sendTurn: (agentId, text) => { heard('sendTurn', agentId, text); return sent() },
        replyPin: () => { told.push('replyPin'); return { ok: false, message: 'never' } },
        sendReply: async () => { told.push('sendReply'); return { ok: false } },
        voiceEnded: (end) => heard('voiceEnded', end), spoke: (agentId) => heard('spoke', agentId),
        log: (line) => { if (line.startsWith('cable: voice → ')) told.push(line) },
      }))
      onTestFinished(() => session.stop())
      port.say(says)
      await settled()
      const write = port.write.bind(port)
      port.write = async (bytes) => {
        await write(bytes)
        told.push(JSON.stringify(port.sent.at(-1)))
      }
      const now = Date.now()
      let turns = 0
      const say = async (begin: Record<string, unknown> = {}, end: Record<string, unknown> = {}) => {
        const uploadId = `u${++turns}`
        told.push(`-- ${uploadId}`)
        port.say({ t: 'voice.begin', uploadId, ...begin })
        for (const frame of heardClip()) port.pcm(frame)
        port.say({ t: 'voice.end', uploadId, ...end })
        await settled()
        return port.sent.at(-1)!
      }
      const command = async (page: Record<string, unknown>, op: string) => {
        port.say({ t: 'draft.command', draftId: page.id, revision: page.revision, requestId: op, op })
        await settled()
      }
      await say({ agentId: 'a1' })
      await say({ agentId: 'a1', cmd: 'research' })
      await say()
      routed = { t: 'sent', agentId: 'a2' }
      await say()
      await say({ agentId: 'a1', selectionId: 'sel', selectionRevision: 2 })
      port.say({ t: 'carry.prepare', carryId: 'quote', requestId: 'prepare', agentId: 'a2', selectionId: 'sel', revision: 2 })
      await settled()
      await say({ agentId: 'a1', carryId: 'quote' })
      await say({ agentId: 'a1', carryId: 'gone' })
      await say({ formId: 'form-one', formRevision: 2 })
      await say({ agentId: 'a2', searchId: 'sel', searchRevision: 2 })
      await session.question('a1', 'q-speak', [{ key: 'scope', q: 'Which scope?', options: ['File', 'Project'], multi: false, canText: true }])
      port.say({ t: 'question.read', agentId: 'a1', requestId: 'read' })
      await settled()
      await say({ agentId: 'a1', questionToken: port.sent.at(-1)!.token, questionIndex: 0 })
      await say({ agentId: 'a1', questionToken: 'stale', questionIndex: 0 })
      const page = await say({ agentId: 'a1' }, { review: true })
      const edited = await say({ draftId: page.id, draftRevision: page.revision, draftOp: 'append' })
      await command(edited, 'send')
      await say({ draftId: page.id, draftRevision: 9, draftOp: 'append' })
      await command(await say({ agentId: 'a1' }, { review: true }), 'discard')
      // The tab's selection takes plain words, so an agent the dial may not talk to is named beside a passage.
      for (const agentId of ['o1', 'o2']) await say({ agentId, carryId: 'quote' })
      sent = async () => ({ ok: false, message: 'Busy.' })
      await say({ agentId: 'a1' })
      await say({ agentId: 'o3', selectionId: 'sel', selectionRevision: 2 })
      sent = async () => { throw new Error('gone') }
      await say({ agentId: 'a1' })
      words = ''
      await say({ agentId: 'a1' })
      port.say({ t: 'voice.begin', uploadId: 'dropped', agentId: 'a1' })
      port.say({ t: 'voice.abort', uploadId: 'dropped' })
      await settled()
      return told.map((line) => line.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<uuid>').replaceAll(String(now), '<now>'))
    }

    it.each([['a round dial', ROUND], ['a round dial that says needs', NEEDS]])('%s', async (_, says) => {
      expect(await script(says)).toEqual(AS_IT_WAS)
    })

    // A Pro names the agent on its own screen, so each plain voice naming a1 reaches a1 (u1, u2, the drafts of u12, u13
    // and u15, u18, u20, u21 and the dropped one), not the window's a2 (#4962). Every other line is as it was.
    it('a Harness Pro', async () => {
      const toA1 = new Set(['u1', 'u2', 'u12', 'u13', 'u15', 'u18', 'u20', 'u21'])
      let at = ''
      const proAsItWas = AS_IT_WAS.map((line) => {
        if (line.startsWith('-- ')) at = line.slice(3)
        return toA1.has(at) ? line.replaceAll('"a2"', '"a1"').replaceAll('Device firmware voice', 'Fix login screen') : line
      })
      expect(await script({ ...ROUND, ...PRO, fw: '0.1.16' })).toEqual(proAsItWas)
    })

    const AS_IT_WAS: string[] = [
      '-- u1',
      'transcribe',
      'sendTurn "a2" "fix the login screen"',
      'voiceEnded {"outcome":"sent","agentId":"a2","since":<now>,"spoken":<now>,"seconds":0.4}',
      'spoke "a2"',
      '{"t":"voice.transcript","routeId":"","text":"fix the login screen","agentId":"a2","agentName":"Device firmware voice","needsConfirm":false,"uploadId":"u1"}',
      '-- u2',
      'transcribe',
      'sendTurn "a2" "/research fix the login screen"',
      'voiceEnded {"outcome":"sent","agentId":"a2","since":<now>,"spoken":<now>,"seconds":0.4}',
      'spoke "a2"',
      '{"t":"voice.transcript","routeId":"","text":"fix the login screen","agentId":"a2","agentName":"Device firmware voice","needsConfirm":false,"uploadId":"u2"}',
      '-- u3',
      'transcribe',
      'routeInWindow "fix the login screen"',
      'route "fix the login screen"',
      'sendTurn "a1" "fix the login screen"',
      'voiceEnded {"outcome":"sent","agentId":"a1","since":<now>,"spoken":<now>,"seconds":0.4}',
      'spoke "a1"',
      '{"t":"voice.transcript","routeId":"","text":"fix the login screen","agentId":"a1","agentName":"Fix login screen","needsConfirm":false,"uploadId":"u3"}',
      '-- u4',
      'transcribe',
      'routeInWindow "fix the login screen"',
      'voiceEnded {"outcome":"sent","agentId":"a2","since":<now>,"spoken":<now>,"seconds":0.4}',
      'spoke "a2"',
      '{"t":"voice.transcript","routeId":"","text":"fix the login screen","agentId":"a2","agentName":"Device firmware voice","needsConfirm":false,"uploadId":"u4"}',
      '-- u5',
      'selectPassage "pin"',
      'selectPassage "cancel"',
      'transcribe',
      'sendTurn "a1" "fix the login screen\\n\\nContext I selected from this agent\'s terminal:\\n> const answer = 42;"',
      'voiceEnded {"outcome":"sent","agentId":"a1","since":<now>,"spoken":<now>,"seconds":0.4}',
      'spoke "a1"',
      '{"t":"voice.transcript","routeId":"","text":"fix the login screen","agentId":"a1","agentName":"Fix login screen","needsConfirm":false,"uploadId":"u5"}',
      'selectPassage "pin"',
      'selectPassage "cancel"',
      '{"t":"carry.state","requestId":"prepare","carryId":"quote","ok":true,"active":true,"sourceName":"Device firmware voice","excerpt":"const answer = 42;","rows":1,"ttlMs":300000}',
      '-- u6',
      'transcribe',
      'sendTurn "a1" "fix the login screen\\n\\nContext I selected from harness \\"Device firmware voice\\":\\n> const answer = 42;"',
      'voiceEnded {"outcome":"sent","agentId":"a1","since":<now>,"spoken":<now>,"seconds":0.4}',
      'spoke "a1"',
      '{"t":"voice.transcript","routeId":"","text":"fix the login screen","agentId":"a1","agentName":"Fix login screen","needsConfirm":false,"carryId":"quote","uploadId":"u6"}',
      '-- u7',
      'voiceEnded {"outcome":"failed","code":"unlisted","agentId":"a1"}',
      'cable: voice → error "The carried text expired. Choose it again."',
      '{"t":"voice.error","message":"The carried text expired. Choose it again.","uploadId":"u7"}',
      '-- u8',
      'form "query.begin"',
      'transcribe',
      'form "query"',
      'form "query.cancel"',
      '{"t":"voice.form","formId":"form-one","ok":true,"active":true,"canQuery":true,"queryId":"u8","revision":2,"uploadId":"u8"}',
      'voiceEnded {"outcome":"other"}',
      '-- u9',
      'selectPassage "read"',
      'transcribe',
      'selectPassage "search"',
      '{"t":"voice.search","agentId":"a2","ok":true,"selectionId":"sel","revision":2,"text":"const answer = 42;","excerpt":"const answer = 42;","rows":1,"extending":false,"query":"fix the login screen","match":0,"matches":0,"uploadId":"u9"}',
      'voiceEnded {"outcome":"other"}',
      '{"t":"question","agentId":"a1","name":"Fix login screen","machine":"","id":"q-speak","questions":[{"key":"","q":"Which scope?","options":[]}]}',
      '{"t":"question.state","agentId":"a1","requestId":"read","name":"Fix login screen","engine":"claude","machine":"","ok":true,"id":"q-speak","token":"<uuid>","questions":[{"key":"scope","q":"Which scope?","options":["File","Project"],"multi":false,"canText":true}],"submitted":false}',
      '-- u10',
      'transcribe',
      '{"t":"voice.question","agentId":"a1","token":"<uuid>","questionIndex":0,"draftId":"<uuid>","text":"fix the login screen","uploadId":"u10"}',
      'voiceEnded {"outcome":"other"}',
      '-- u11',
      'cable: voice → error "This question changed. Open it again."',
      '{"t":"voice.error","message":"This question changed. Open it again.","uploadId":"u11"}',
      'voiceEnded {"outcome":"other"}',
      '-- u12',
      'transcribe',
      '{"t":"voice.draft","ok":true,"active":true,"id":"<uuid>","revision":1,"agentId":"a2","name":"Device firmware voice","context":"","text":"fix the login screen","position":1,"total":1,"canUndo":false,"canSend":true,"locked":false,"uploadId":"u12"}',
      'voiceEnded {"outcome":"other"}',
      '-- u13',
      'transcribe',
      '{"t":"voice.draft","ok":true,"active":true,"id":"<uuid>","revision":2,"agentId":"a2","name":"Device firmware voice","context":"","text":"fix the login screen\\n\\nfix the login screen","position":1,"total":1,"canUndo":true,"canSend":true,"locked":false,"uploadId":"u13"}',
      'voiceEnded {"outcome":"other"}',
      'sendTurn "a2" "fix the login screen\\n\\nfix the login screen"',
      'voiceEnded {"outcome":"draft_sent","agentId":"a2","since":<now>}',
      'spoke "a2"',
      '{"t":"draft.state","requestId":"send","ok":true,"active":false,"id":"<uuid>","revision":2,"sent":true}',
      '-- u14',
      'cable: voice → error "That draft changed. Review it again."',
      '{"t":"voice.error","message":"That draft changed. Review it again.","uploadId":"u14"}',
      'voiceEnded {"outcome":"other"}',
      '-- u15',
      'transcribe',
      '{"t":"voice.draft","ok":true,"active":true,"id":"<uuid>","revision":1,"agentId":"a2","name":"Device firmware voice","context":"","text":"fix the login screen","position":1,"total":1,"canUndo":false,"canSend":true,"locked":false,"uploadId":"u15"}',
      'voiceEnded {"outcome":"other"}',
      '{"t":"draft.state","requestId":"discard","ok":true,"active":false,"id":"<uuid>","revision":1}',
      '-- u16',
      'voiceEnded {"outcome":"failed","code":"refused","agentId":"o1"}',
      'cable: voice → error "This agent is in Orca. Type your reply in Orca."',
      '{"t":"voice.error","message":"This agent is in Orca. Type your reply in Orca.","uploadId":"u16"}',
      '-- u17',
      'voiceEnded {"outcome":"failed","code":"refused","agentId":"o2"}',
      'cable: voice → error "Restart Claude Code for voice."',
      '{"t":"voice.error","message":"Restart Claude Code for voice.","uploadId":"u17"}',
      '-- u18',
      'transcribe',
      'sendTurn "a2" "fix the login screen"',
      'voiceEnded {"outcome":"failed","code":"refused","agentId":"a2"}',
      'cable: voice → error "Busy."',
      '{"t":"voice.error","message":"Busy.","uploadId":"u18"}',
      '-- u19',
      'selectPassage "pin"',
      'selectPassage "cancel"',
      'transcribe',
      'sendTurn "o3" "fix the login screen\\n\\nContext I selected from this agent\'s terminal:\\n> const answer = 42;"',
      'voiceEnded {"outcome":"failed","code":"refused","agentId":"o3"}',
      'cable: voice → error (refused in Orca)',
      '{"t":"voice.error","message":"Busy.","uploadId":"u19"}',
      '-- u20',
      'transcribe',
      'sendTurn "a2" "fix the login screen"',
      'voiceEnded {"outcome":"failed","code":"send_failed","agentId":"a2"}',
      'cable: voice → error "Could not send. Check the terminal before trying again."',
      '{"t":"voice.error","message":"Could not send. Check the terminal before trying again.","uploadId":"u20"}',
      '-- u21',
      // Heard, with no words, and sent as it came: not sent again, as it would be the same request (#5340).
      'transcribe',
      'voiceEnded {"outcome":"failed","code":"speech_no_words","agentId":"a2"}',
      'cable: voice → error "Didn\'t catch that"',
      '{"t":"voice.error","message":"Didn\'t catch that","uploadId":"u21"}',
      'voiceEnded {"outcome":"cancelled","agentId":"a2"}',
    ]
  })
})

describe('spoken output search purpose', () => {
  const metadata = { agentId: 'a2', searchId: 'search-one', searchRevision: 3 }
  const read = { ok: true as const, selectionId: 'search-one', revision: 3, rows: 1, excerpt: 'line', extending: false }
  it.each([0, 2])('returns %i matches without routing, delivering, or drafting', async matches => {
    const selectPassage = vi.fn<NonNullable<CableHost['selectPassage']>>(async c => c.op === 'read' ? read : {
      ...read, revision: 4, query: c.query, match: matches ? 1 : 0, matches, rows: matches ? 1 : 0, excerpt: matches ? 'ERROR [x]' : '',
    })
    const route = vi.fn(), routeInWindow = vi.fn()
    const host = makeHost({ selectPassage, route, routeInWindow, transcribe: async () => transcription('error [x].') })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'voice.begin', uploadId: 'search-voice', ...metadata })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end', review: true })
      await vi.waitFor(() => expect(port.types()).toContain('voice.search'))
      expect(selectPassage.mock.calls.map(([c]) => c.op)).toEqual(['read', 'search'])
      expect(selectPassage).toHaveBeenLastCalledWith({ op: 'search', agentId: 'a2', selectionId: 'search-one', revision: 3, query: 'error [x]' })
      expect(port.sent.at(-1)).toMatchObject({ t: 'voice.search', uploadId: 'search-voice', agentId: 'a2', matches })
      expect(host.sendTurn).not.toHaveBeenCalled(); expect(route).not.toHaveBeenCalled(); expect(routeInWindow).not.toHaveBeenCalled()
      expect(port.types()).not.toContain('voice.draft')
    } finally { await session.stop() }
  })
  it.each([{searchId:17}, {searchRevision:3}, {searchId:'bad id'}, {searchRevision:0}, {searchRevision:0x80000000},
    {cmd:''}, {formId:'f'}, {selectionId:'s'}, {carryId:'c'}, {draftId:'d'}, {questionToken:'q'}])(
    'malformed or mixed metadata never falls back to task input: %j', async extra => {
      const transcribe = vi.fn(), route = vi.fn(), selectPassage = vi.fn()
      const host = makeHost({ transcribe, route, selectPassage }), { session, port } = await connect(host)
      try {
        port.say({ t:'voice.begin', uploadId:'bad-search', ...metadata, ...extra,
          ...(Object.keys(extra).length === 1 && 'searchRevision' in extra && extra.searchRevision === 3 ? {searchId:undefined} : {}) })
        for (const frame of heardClip()) port.pcm(frame)
        port.say({t:'voice.end'})
        await vi.waitFor(() => expect(port.types()).toContain('voice.error'))
        expect(host.sendTurn).not.toHaveBeenCalled(); expect(transcribe).not.toHaveBeenCalled(); expect(route).not.toHaveBeenCalled()
      } finally { await session.stop() }
    })
  it('discard during transcription cancels only the original cursor', async () => {
    let finish!: (s:string)=>void
    const transcribe=vi.fn(()=>new Promise<Transcription>(r=>{finish=(text)=>r(transcription(text))}))
    const selectPassage=vi.fn<NonNullable<CableHost['selectPassage']>>(async()=>read)
    const host=makeHost({selectPassage,transcribe}), {session,port}=await connect(host)
    try {
      port.say({t:'voice.begin',uploadId:'cancel-search',...metadata})
      for (const frame of heardClip()) port.pcm(frame)
      port.say({t:'voice.end'})
      await vi.waitFor(()=>expect(transcribe).toHaveBeenCalled())
      port.say({t:'voice.abort',uploadId:'cancel-search'}); await settle(); finish('late phrase'); await settle()
      expect(selectPassage.mock.calls.map(([c])=>c.op)).toEqual(['read','cancel'])
      expect(selectPassage).toHaveBeenLastCalledWith({op:'cancel',agentId:'a2',selectionId:'search-one',revision:3})
      expect(port.types()).not.toContain('voice.search'); expect(host.sendTurn).not.toHaveBeenCalled()
    } finally {await session.stop()}
  })

  describe('custom pets', () => {
    const A = 'a'.repeat(16)
    const B = 'b'.repeat(16)
    const NEW = 'c'.repeat(16)
    /** Packs another computer put on the dial: this one never maps them. */
    const F = ['1', '2', '3', '4'].map((d) => d.repeat(16))
    /** A pack the size of two slices; the crc field is the u32 at offset 18, as in the real header. */
    const pack = (fill: number, size = 20_000) => { const b = Buffer.alloc(size, fill); b[4] = 1; b.writeUInt32LE(0xdeadbeef, 18); return b }
    const packs: Record<string, Buffer> = { [A]: pack(1), [B]: pack(2, 100), [NEW]: pack(3, 100) }
    /** The version 1 bytes of a pack, shorter and with their own crc: the id is the same. */
    const v1Packs: Record<string, Buffer> = {}
    const fakeStore = (mapping: { all: string | null; engines: Record<string, string> }) => {
      const store = {
        current: mapping,
        mapping: () => ({ all: store.current.all, engines: { ...store.current.engines } }),
        // A different size for each version, as the real store's bytes are; the asked version is kept for the specs.
        asked: [] as Array<[string, number | undefined]>,
        pack: async (id: string, version?: number) => {
          store.asked.push([id, version])
          return version === 1 ? v1Packs[id] ?? packs[id] : packs[id]
        },
      }
      return store
    }
    const hello = { t: 'hello', product: 'harness', fw: '0.0.1', proto: 3, mac: 'aa:bb' }
    const petTypes = (port: LoopbackPort) => port.types().filter((t) => t.startsWith('pet.'))

    it('hello without pets: no pet traffic', async () => {
      const store = fakeStore({ all: A, engines: {} })
      const { session, port } = await connect(makeHost({ pets: () => store as unknown as PetStore }))
      port.say(hello)
      await settle()
      expect(petTypes(port)).toEqual([])
      expect(session.petDial()).toEqual({ supported: false, held: [], sending: null, errors: {} })
      await session.stop()
    })

    it('hello with pets:1 and petIds [] → pet.map then pet.offer for the first mapped pack', async () => {
      const store = fakeStore({ all: A, engines: { claude: B } })
      const { session, port } = await connect(makeHost({ pets: () => store as unknown as PetStore }))
      port.say({ ...hello, pets: 1, petIds: [] })
      await settle()
      expect(port.sent.find((m) => m.t === 'pet.map')).toEqual({ t: 'pet.map', all: A, engines: { claude: B } })
      const offers = port.sent.filter((m) => m.t === 'pet.offer')
      // One transfer at a time: the second offer waits for pet.done of the first.
      expect(offers).toEqual([{ t: 'pet.offer', id: A, size: 20_000, crc: 0xdeadbeef }])
      expect(petTypes(port).slice(0, 2)).toEqual(['pet.map', 'pet.offer'])
      expect(port.types().indexOf('welcome')).toBeLessThan(port.types().indexOf('pet.map'))
      expect(port.petSlices).toHaveLength(0) // nothing before pet.accept
      port.say({ t: 'pet.accept', id: A })
      await settle()
      expect(port.petSlices.map((b) => b.length)).toEqual([8192, 8192]) // the 16 KB credit window
      expect(session.petDial().sending).toEqual({ id: A, percent: 0 })
      port.say({ t: 'pet.progress', id: A, written: 16384 })
      await settle()
      expect(Buffer.concat(port.petSlices).equals(packs[A])).toBe(true)
      expect(session.petDial().sending).toEqual({ id: A, percent: 81 })
      port.say({ t: 'pet.done', id: A })
      await settle()
      expect(session.petDial()).toEqual({ supported: true, held: [A], sending: { id: B, percent: 0 }, errors: {} })
      expect(port.sent.filter((m) => m.t === 'pet.offer').map((m) => m.id)).toEqual([A, B])
      await session.stop()
    })

    it('a hello built before pet.done does not resend the pack it just stored', async () => {
      // Seen on a dial 2026-10-08: its greeting, assembled while the pack was still arriving, landed after the
      // pet.done and read as "holds nothing" — both packs went over twice.
      const store = fakeStore({ all: B, engines: {} })
      const { session, port } = await connect(makeHost({ pets: () => store as unknown as PetStore }))
      port.say({ ...hello, pets: 1, petIds: [] })
      await settle()
      port.say({ t: 'pet.accept', id: B })
      await settle()
      port.say({ t: 'pet.done', id: B })
      await settle()
      port.say({ ...hello, pets: 1, petIds: [] })
      await settle()
      expect(port.sent.filter((m) => m.t === 'pet.offer').map((m) => m.id)).toEqual([B])
      expect(session.petDial().held).toEqual([B])
      await session.stop()
    })

    it('a cut transfer is resent after reattach', async () => {
      const store = fakeStore({ all: B, engines: {} })
      const ports: LoopbackPort[] = []
      const session = new CableSession(makeHost({ pets: () => store as unknown as PetStore }), tmpLog(), async (onData, onClosed) => {
        const next = new LoopbackPort(onData, onClosed)
        ports.push(next)
        return next
      })
      session.start()
      await vi.waitFor(() => expect(ports).toHaveLength(1))
      ports[0].say({ ...hello, pets: 1, petIds: [] })
      await settle()
      ports[0].say({ t: 'pet.accept', id: B })
      await settle()
      expect(session.petDial().sending?.id).toBe(B)
      await ports[0].close('cable pulled')
      await settle()
      expect(session.petDial()).toEqual({ supported: false, held: [], sending: null, errors: {} })
      // The session's tick reopens the port; the dial greets again, having kept nothing of the cut pack.
      await vi.waitFor(() => expect(ports).toHaveLength(2), NEXT_TICKS)
      ports[1].say({ ...hello, pets: 1, petIds: [] })
      await settle()
      expect(ports[1].sent.filter((m) => m.t === 'pet.offer')).toEqual([{ t: 'pet.offer', id: B, size: 100, crc: 0xdeadbeef }])
      await session.stop()
    })

    it('pet.error memory → reported in petDial; the next hello forgives it, a crc refusal stays until the mapping changes', async () => {
      const store = fakeStore({ all: A, engines: { claude: B } })
      const { session, port } = await connect(makeHost({ pets: () => store as unknown as PetStore }))
      port.say({ ...hello, pets: 1, petIds: [] })
      await settle()
      port.say({ t: 'pet.error', id: A, reason: 'memory' })
      await settle()
      expect(session.petDial().held).toEqual([])
      expect(session.petDial().errors).toEqual({ [A]: 'memory' })
      expect(session.petDial().sending?.id).toBe(B)
      // The next pack is still tried; the refused one is not retried by the sync itself.
      expect(port.sent.filter((m) => m.t === 'pet.offer').map((m) => m.id)).toEqual([A, B])
      port.say({ t: 'pet.error', id: B, reason: 'crc' })
      await settle()
      expect(session.petDial().errors).toEqual({ [A]: 'memory', [B]: 'crc' })
      // A greeting forgives the moment's trouble (memory), not the pack the dial found wrong (crc).
      port.say({ ...hello, pets: 1, petIds: [] })
      await settle()
      expect(port.sent.filter((m) => m.t === 'pet.offer').map((m) => m.id)).toEqual([A, B, A])
      expect(session.petDial().errors).toEqual({ [B]: 'crc' })
      // A changed mapping clears everything.
      await session.petsChanged()
      expect(session.petDial().errors).toEqual({})
      await session.stop()
    })

    it('a dial\'s refusal of a pet is logged by its code or length', async () => {
      const lines: string[] = []
      const store = fakeStore({ all: A, engines: { claude: B } })
      const { session, port } = await connect(makeHost({ pets: () => store as unknown as PetStore, log: (line) => lines.push(line) }))
      port.say({ ...hello, pets: 1, petIds: [] })
      await settle()
      port.say({ t: 'pet.error', id: A, reason: 'memory' })
      await settle()
      port.say({ t: 'pet.error', id: B, reason: 'no room for /Users/sentinel/pets' })
      await settle()
      // The dial's own word stays where the person reads it.
      expect(session.petDial().errors).toEqual({ [A]: 'memory', [B]: 'no room for /Users/sentinel/pets' })
      expect(lines).toContain(`cable: dial refused pet ${A}: text(6)`)
      expect(lines.join('\n')).not.toContain('sentinel')
      await session.stop()
    })

    it('a hello that lost a held pack abandons the transfer in flight and offers again', async () => {
      const store = fakeStore({ all: A, engines: { claude: B } })
      const { session, port } = await connect(makeHost({ pets: () => store as unknown as PetStore }))
      port.say({ ...hello, pets: 1, petIds: [B] })
      await settle()
      port.say({ t: 'pet.accept', id: A })
      await settle()
      expect(session.petDial().sending?.id).toBe(A)
      port.say({ ...hello, pets: 1, petIds: [] }) // rebooted under the open link: it holds nothing
      await settle()
      expect(port.sent.filter((m) => m.t === 'pet.offer').map((m) => m.id)).toEqual([A, A])
      expect(session.petDial().sending).toEqual({ id: A, percent: 0 })
      // A keepalive that merely does not list the pack in flight leaves it alone.
      port.say({ ...hello, pets: 1, petIds: [] })
      await settle()
      expect(port.sent.filter((m) => m.t === 'pet.offer')).toHaveLength(2)
      await session.stop()
    })

    it('a memory refusal drops a spare pack once and offers again after 1.5 s', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const store = fakeStore({ all: A, engines: {} })
        const { session, port } = await connect(makeHost({ pets: () => store as unknown as PetStore }))
        const drops = () => port.sent.filter((m) => m.t === 'pet.drop').map((m) => m.id)
        const offers = () => port.sent.filter((m) => m.t === 'pet.offer').map((m) => m.id)
        port.say({ ...hello, pets: 1, petIds: [F[0], F[1]] }) // another computer's packs, with slots to spare
        await vi.advanceTimersByTimeAsync(5)
        expect(drops()).toEqual([])
        expect(offers()).toEqual([A])
        port.say({ t: 'pet.error', id: A, reason: 'memory' })
        await vi.advanceTimersByTimeAsync(1_000)
        expect(drops()).toEqual([F[0]])
        expect(offers()).toEqual([A])
        await vi.advanceTimersByTimeAsync(600)
        expect(offers()).toEqual([A, A])
        // Only once.
        port.say({ t: 'pet.error', id: A, reason: 'memory' })
        await vi.advanceTimersByTimeAsync(5_000)
        expect(drops()).toEqual([F[0]])
        expect(offers()).toEqual([A, A])
        // A keepalive forgives the refusal and offers again; a refusal of it drops nothing more.
        port.say({ ...hello, pets: 1, petIds: [F[1]] })
        await vi.advanceTimersByTimeAsync(5)
        expect(offers()).toEqual([A, A, A])
        port.say({ t: 'pet.error', id: A, reason: 'memory' })
        await vi.advanceTimersByTimeAsync(5_000)
        expect(drops()).toEqual([F[0]])
        expect(offers()).toEqual([A, A, A])
        await session.stop()
      } finally {
        vi.useRealTimers()
      }
    })

    it('a memory refusal right after this computer swapped its own pack is offered once more after 1.5 s', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const store = fakeStore({ all: B, engines: {} })
        const { session, port } = await connect(makeHost({ pets: () => store as unknown as PetStore }))
        const drops = () => port.sent.filter((m) => m.t === 'pet.drop').map((m) => m.id)
        const offers = () => port.sent.filter((m) => m.t === 'pet.offer').map((m) => m.id)
        port.say({ ...hello, pets: 1, petIds: [B] })
        await vi.advanceTimersByTimeAsync(5)
        store.current = { all: A, engines: {} }
        await session.petsChanged()
        expect(drops()).toEqual([B])
        expect(offers()).toEqual([A])
        // No spare pack to free: the dropped one's memory is still settling, so the same pack is offered once more.
        port.say({ t: 'pet.error', id: A, reason: 'memory' })
        await vi.advanceTimersByTimeAsync(1_000)
        expect(offers()).toEqual([A])
        await vi.advanceTimersByTimeAsync(600)
        expect(offers()).toEqual([A, A])
        expect(drops()).toEqual([B])
        await session.stop()
      } finally {
        vi.useRealTimers()
      }
    })

    it('a busy refusal (the dial holds more than its hello said) drops a spare pack and offers again after 1.5 s', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const store = fakeStore({ all: A, engines: {} })
        const { session, port } = await connect(makeHost({ pets: () => store as unknown as PetStore }))
        const drops = () => port.sent.filter((m) => m.t === 'pet.drop').map((m) => m.id)
        const offers = () => port.sent.filter((m) => m.t === 'pet.offer').map((m) => m.id)
        port.say({ ...hello, pets: 1, petIds: [F[0], F[1], F[2]] })
        await vi.advanceTimersByTimeAsync(5)
        expect(drops()).toEqual([])
        expect(offers()).toEqual([A])
        port.say({ t: 'pet.error', id: A, reason: 'busy' })
        await vi.advanceTimersByTimeAsync(1_000)
        expect(drops()).toEqual([F[0]])
        expect(offers()).toEqual([A])
        await vi.advanceTimersByTimeAsync(600)
        expect(offers()).toEqual([A, A])
        await session.stop()
      } finally {
        vi.useRealTimers()
      }
    })

    it('two computers: a second computer with no pets keeps the first one\'s packs', async () => {
      const first = fakeStore({ all: A, engines: {} })
      const one = await connect(makeHost({ pets: () => first as unknown as PetStore }))
      one.port.say({ ...hello, pets: 1, petIds: [] })
      await settle()
      one.port.say({ t: 'pet.accept', id: A })
      await settle()
      one.port.say({ t: 'pet.done', id: A })
      await settle()
      expect(one.session.petDial().held).toEqual([A])
      await one.session.stop()
      const second = fakeStore({ all: null, engines: {} })
      const log = tmpLog()
      const { session, port } = await connect(makeHost({ pets: () => second as unknown as PetStore }), log)
      port.say({ ...hello, pets: 1, petIds: [A] })
      await settle()
      port.say({ ...hello, pets: 1, petIds: [A] }) // keepalive
      await settle()
      expect(port.sent.filter((m) => m.t === 'pet.map')).toEqual([{ t: 'pet.map', all: null, engines: {} }])
      expect(petTypes(port)).toEqual(['pet.map'])
      expect(session.petDial().held).toEqual([A])
      await log.flush()
      expect(readFileSync(log.currentPath, 'utf8')).not.toContain('dropped for room')
      await session.stop()
    })

    it('a full dial of foreign packs: one spare dropped just before each offer, in the dial\'s order', async () => {
      const store = fakeStore({ all: A, engines: { claude: B } })
      const log = tmpLog()
      const { session, port } = await connect(makeHost({ pets: () => store as unknown as PetStore }), log)
      const drops = () => port.sent.filter((m) => m.t === 'pet.drop').map((m) => m.id)
      port.say({ ...hello, pets: 1, petIds: F })
      await settle()
      expect(petTypes(port)).toEqual(['pet.map', 'pet.drop', 'pet.offer'])
      expect(port.sent.filter((m) => m.t === 'pet.drop')).toEqual([{ t: 'pet.drop', id: F[0] }])
      expect(port.sent.filter((m) => m.t === 'pet.offer').map((m) => m.id)).toEqual([A])
      // The stored pack fills the freed slot: the next offer makes room again, with the next pack the dial listed.
      port.say({ t: 'pet.done', id: A })
      await settle()
      expect(petTypes(port).slice(3)).toEqual(['pet.drop', 'pet.offer'])
      expect(drops()).toEqual([F[0], F[1]])
      expect(port.sent.filter((m) => m.t === 'pet.offer').map((m) => m.id)).toEqual([A, B])
      port.say({ t: 'pet.error', id: B, reason: 'crc' })
      await settle()
      expect(drops()).toEqual([F[0], F[1]])
      await log.flush()
      // The dial's log names the line without its `cable: ` prefix.
      expect(readFileSync(log.currentPath, 'utf8').split(`pet ${F[0]} dropped for room`)).toHaveLength(2)
      await session.stop()
    })

    it('a memory refusal of a pack just made room for drops nothing more and offers again after 1.5 s', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const store = fakeStore({ all: A, engines: {} })
        const { session, port } = await connect(makeHost({ pets: () => store as unknown as PetStore }))
        const drops = () => port.sent.filter((m) => m.t === 'pet.drop').map((m) => m.id)
        const offers = () => port.sent.filter((m) => m.t === 'pet.offer').map((m) => m.id)
        port.say({ ...hello, pets: 1, petIds: F })
        await vi.advanceTimersByTimeAsync(5)
        expect(drops()).toEqual([F[0]])
        expect(offers()).toEqual([A])
        // The dial freed the slot at once, the memory only at its next frame: waiting is enough.
        port.say({ t: 'pet.error', id: A, reason: 'memory' })
        await vi.advanceTimersByTimeAsync(1_000)
        expect(drops()).toEqual([F[0]])
        expect(offers()).toEqual([A])
        await vi.advanceTimersByTimeAsync(600)
        expect(offers()).toEqual([A, A])
        expect(drops()).toEqual([F[0]])
        await session.stop()
      } finally {
        vi.useRealTimers()
      }
    })

    it('a later offer of a pack once made room for, into a dial with a free slot, still drops a spare on a memory refusal', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const store = fakeStore({ all: A, engines: {} })
        const { session, port } = await connect(makeHost({ pets: () => store as unknown as PetStore }))
        const drops = () => port.sent.filter((m) => m.t === 'pet.drop').map((m) => m.id)
        const offers = () => port.sent.filter((m) => m.t === 'pet.offer').map((m) => m.id)
        port.say({ ...hello, pets: 1, petIds: F })
        await vi.advanceTimersByTimeAsync(5)
        port.say({ t: 'pet.done', id: A })
        await vi.advanceTimersByTimeAsync(5)
        // The pet goes and comes back on this link: the second offer has a free slot, so no spare went for it.
        store.current = { all: null, engines: {} }
        await session.petsChanged()
        store.current = { all: A, engines: {} }
        await session.petsChanged()
        expect(drops()).toEqual([F[0], A])
        expect(offers()).toEqual([A, A])
        port.say({ t: 'pet.error', id: A, reason: 'memory' })
        await vi.advanceTimersByTimeAsync(1_000)
        expect(drops()).toEqual([F[0], A, F[1]])
        await vi.advanceTimersByTimeAsync(600)
        expect(offers()).toEqual([A, A, A])
        await session.stop()
      } finally {
        vi.useRealTimers()
      }
    })

    it('a pack newer than the dial reads is never made room for', async () => {
      const store = fakeStore({ all: B, engines: {} })
      packs[B][4] = 2
      try {
        const { session, port } = await connect(makeHost({ pets: () => store as unknown as PetStore }))
        port.say({ ...hello, pets: 1, petIds: F })
        await settle()
        expect(petTypes(port)).toEqual(['pet.map'])
        await session.stop()
      } finally {
        packs[B][4] = 1
      }
    })

    it('a pack held at the hello and mapped, then unmapped, is dropped at once', async () => {
      const store = fakeStore({ all: B, engines: {} })
      const { session, port } = await connect(makeHost({ pets: () => store as unknown as PetStore }))
      port.say({ ...hello, pets: 1, petIds: [B] })
      await settle()
      store.current = { all: NEW, engines: {} }
      await session.petsChanged()
      await settle()
      expect(petTypes(port)).toEqual(['pet.map', 'pet.map', 'pet.drop', 'pet.offer'])
      expect(port.sent.filter((m) => m.t === 'pet.drop')).toEqual([{ t: 'pet.drop', id: B }])
      expect(port.sent.filter((m) => m.t === 'pet.offer').map((m) => m.id)).toEqual([NEW])
      await session.stop()
    })

    it('after a reattach, a pack this computer sent on the last link is spare', async () => {
      const store = fakeStore({ all: B, engines: {} })
      const ports: LoopbackPort[] = []
      const session = new CableSession(makeHost({ pets: () => store as unknown as PetStore }), tmpLog(), async (onData, onClosed) => {
        const next = new LoopbackPort(onData, onClosed)
        ports.push(next)
        return next
      })
      session.start()
      await vi.waitFor(() => expect(ports).toHaveLength(1))
      ports[0].say({ ...hello, pets: 1, petIds: [] })
      await settle()
      ports[0].say({ t: 'pet.accept', id: B })
      await settle()
      ports[0].say({ t: 'pet.done', id: B })
      await settle()
      await ports[0].close('cable pulled')
      await settle()
      // The pet changed while the dial was on another computer.
      store.current = { all: NEW, engines: {} }
      await vi.waitFor(() => expect(ports).toHaveLength(2), NEXT_TICKS)
      ports[1].say({ ...hello, pets: 1, petIds: [B] })
      await settle()
      expect(ports[1].sent.filter((m) => m.t === 'pet.drop')).toEqual([])
      expect(ports[1].sent.filter((m) => m.t === 'pet.offer').map((m) => m.id)).toEqual([NEW])
      await session.stop()
    })

    it('hello.pets is the newest pack version the dial reads', async () => {
      const store = fakeStore({ all: A, engines: {} })
      const { session, port } = await connect(makeHost({ pets: () => store as unknown as PetStore }))
      port.say({ ...hello, pets: 3, petIds: [] })
      await settle()
      expect(session.petDial().supported).toBe(true)
      expect(port.sent.filter((m) => m.t === 'pet.offer')).toHaveLength(1)
      await session.stop()
    })

    it('a dial that reads pets:1 gets the version 1 pack and pets:2 the version 2 one, of the same id', async () => {
      v1Packs[A] = pack(4, 19_000)
      v1Packs[A].writeUInt32LE(0x1111, 18)
      packs[A][4] = 2
      const offerFor = async (pets: number) => {
        const store = fakeStore({ all: A, engines: {} })
        const { session, port } = await connect(makeHost({ pets: () => store as unknown as PetStore }))
        port.say({ ...hello, pets, petIds: [] })
        await settle()
        const offers = port.sent.filter((m) => m.t === 'pet.offer')
        await session.stop()
        return { offers, asked: store.asked }
      }
      try {
        const one = await offerFor(1)
        expect(one.asked[0]).toEqual([A, 1])
        expect(one.offers).toEqual([{ t: 'pet.offer', id: A, size: 19_000, crc: 0x1111 }])
        const two = await offerFor(2)
        expect(two.asked[0]).toEqual([A, 2])
        expect(two.offers).toEqual([{ t: 'pet.offer', id: A, size: 20_000, crc: 0xdeadbeef }])
        // A dial newer than we are is given what we write.
        expect((await offerFor(5)).asked[0]).toEqual([A, 2])
      } finally {
        packs[A][4] = 1
        delete v1Packs[A]
      }
    })

    it('a pack newer than the dial reads is not offered', async () => {
      const store = fakeStore({ all: B, engines: {} })
      packs[B][4] = 2
      const { session, port } = await connect(makeHost({ pets: () => store as unknown as PetStore }))
      port.say({ ...hello, pets: 1, petIds: [] })
      await settle()
      expect(port.sent.filter((m) => m.t === 'pet.offer')).toEqual([])
      packs[B][4] = 1
      await session.stop()
    })

    it('firmware offer pending → pet transfer waits', async () => {
      const store = fakeStore({ all: B, engines: {} })
      const host = makeHost({
        pets: () => store as unknown as PetStore,
        firmwareFor: async () => ({ version: '9.9.9', image: Buffer.alloc(2048, 9), sha256: 'x'.repeat(64) }),
      })
      const { session, port } = await connect(host)
      port.say({ ...hello, pets: 1, petIds: [] })
      await settle()
      expect(port.types()).toContain('fw.offer')
      expect(port.types()).toContain('pet.map') // the map is a message, not a transfer
      expect(port.types()).not.toContain('pet.offer')
      port.say({ t: 'fw.error', message: 'no' })
      await settle()
      expect(port.sent.filter((m) => m.t === 'pet.offer').map((m) => m.id)).toEqual([B])
      await session.stop()
    })

    it('a stalled pet transfer times out after 10 s without progress, records timeout, and moves on', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const store = fakeStore({ all: A, engines: { claude: B } })
        const { session, port } = await connect(makeHost({ pets: () => store as unknown as PetStore }))
        port.say({ ...hello, pets: 1, petIds: [] })
        await vi.advanceTimersByTimeAsync(5)
        expect(port.sent.filter((m) => m.t === 'pet.offer').map((m) => m.id)).toEqual([A])
        await vi.advanceTimersByTimeAsync(9_000)
        // progress resets the timer
        port.say({ t: 'pet.accept', id: A })
        await vi.advanceTimersByTimeAsync(9_000)
        expect(session.petDial().errors).toEqual({})
        await vi.advanceTimersByTimeAsync(1_500)
        expect(session.petDial().errors).toEqual({ [A]: 'timeout' })
        expect(port.sent.filter((m) => m.t === 'pet.drop')).toEqual([{ t: 'pet.drop', id: A }])
        expect(session.petDial().sending?.id).toBe(B)
        expect(port.sent.filter((m) => m.t === 'pet.offer').map((m) => m.id)).toEqual([A, B])
        await session.stop()
      } finally {
        vi.useRealTimers()
      }
    })

    it('petsChanged during the firmwareFor await → no fw.offer once a pet transfer started', async () => {
      const store = fakeStore({ all: A, engines: {} })
      let release: () => void = () => {}
      const gate = new Promise<void>((r) => { release = r })
      let calls = 0
      const host = makeHost({
        pets: () => store as unknown as PetStore,
        firmwareFor: async () => {
          calls++
          if (calls === 1) return null
          await gate
          return { version: '9.9.9', image: Buffer.alloc(2048, 9), sha256: 'x'.repeat(64) }
        },
      })
      const { session, port } = await connect(host)
      port.say({ ...hello, pets: 1, petIds: [A] }) // holds everything: nothing to send yet
      await settle()
      port.say({ ...hello, pets: 1, petIds: [A] }) // keepalive: parks inside firmwareFor
      await settle()
      expect(calls).toBe(2)
      store.current = { all: A, engines: { claude: B } }
      await session.petsChanged()
      await settle()
      expect(port.sent.filter((m) => m.t === 'pet.offer').map((m) => m.id)).toEqual([B])
      release()
      await settle()
      expect(port.types()).not.toContain('fw.offer')
      await session.stop()
    })

    it('a foreign pack is kept at the hello; the next missing pack is offered after pet.done', async () => {
      const store = fakeStore({ all: A, engines: { claude: B } })
      const { session, port } = await connect(makeHost({ pets: () => store as unknown as PetStore }))
      port.say({ ...hello, pets: 1, petIds: [NEW] })
      await settle()
      expect(port.sent.filter((m) => m.t === 'pet.drop')).toEqual([])
      port.say({ t: 'pet.done', id: A })
      await settle()
      expect(port.sent.filter((m) => m.t === 'pet.offer').map((m) => m.id)).toEqual([A, B])
      await session.stop()
    })

    it('petsChanged with a new mapping → pet.map resent and only the missing pack offered', async () => {
      const store = fakeStore({ all: B, engines: {} })
      const { session, port } = await connect(makeHost({ pets: () => store as unknown as PetStore }))
      port.say({ ...hello, pets: 1, petIds: [B] })
      await settle()
      expect(petTypes(port)).toEqual(['pet.map'])
      port.sent.length = 0
      store.current = { all: B, engines: { claude: NEW } }
      await session.petsChanged()
      await settle()
      expect(port.sent.filter((m) => m.t === 'pet.map')).toEqual([{ t: 'pet.map', all: B, engines: { claude: NEW } }])
      expect(port.sent.filter((m) => m.t === 'pet.offer').map((m) => m.id)).toEqual([NEW])
      // An unchanged mapping says nothing more.
      port.say({ t: 'pet.done', id: NEW })
      await settle()
      port.sent.length = 0
      await session.petsChanged()
      expect(petTypes(port)).toEqual([])
      // A pack nothing maps any more is dropped.
      store.current = { all: B, engines: {} }
      await session.petsChanged()
      await settle()
      expect(port.sent.filter((m) => m.t === 'pet.drop')).toEqual([{ t: 'pet.drop', id: NEW }])
      await session.stop()
    })
  })
})

// ── hello capabilities ────────────────────────────────────────────────────────────────────────────────
//
// The Harness Pro and the round dial are two clients of one daemon. What the hello NAMES decides what the
// daemon adds for that session; a hello that names nothing gets exactly the frames it always got.
describe('hello capabilities', () => {
  const PRO_HELLO = { t: 'hello', product: 'harness', mac: 'aa:bb', board: 'pro', swarms: 'members-v1',
    recap: 'long-v1', activity: 'steps-v1', player: 'library-v1' }
  /** Harness Max runs the Pro's cable and says the Pro's hello, as board "max" and with no `ota`. */
  const MAX_HELLO = { ...PRO_HELLO, board: 'max', hw: 'harness-max' }
  const answer = '## Kết quả\n\n' + Array.from({ length: 500 }, (_, i) => `**từ${i}**`).join(' ')
  const uuid = (n: number) => `${String(n).padStart(8, '0')}-aaaa-bbbb-cccc-${'d'.repeat(12)}`
  const library = Array.from({ length: 71 }, (_, i) => ({ id: `session-${i}`, machineId: `machine-${i % 4}`,
    name: `Session ${i}`, engine: 'codex', status: 'paused' as const, lastActivityAt: Date.now() - 120_000 }))
  const swarmsOf = (agentIds: string[][]) => ({ selected: 't1', tiles: [] as never[],
    swarms: agentIds.map((ids, i) => ({ id: `t${i + 1}`, name: `Tab ${i + 1}`, agents: ids.length, agentIds: ids, panes: ids.length })) })
  const ofType = (port: LoopbackPort, t: string) => port.sent.filter((m) => m.t === t)

  /** A host that offers everything a Pro could ask for, so only the hello decides what is sent. */
  function richHost(over: Partial<CableHost> = {}) {
    return makeHost({
      activityText: async () => 'Working',
      activitySnapshot: async () => ({ text: 'Working', action: 'Reading the spec', elapsedSeconds: 931 }),
      listSwarms: () => swarmsOf([['a1', 'a2'], ['a3']]),
      recentSummaries: async () => [{ recap: 'r', text: 'b', fullText: answer }],
      playerLibrary: async () => library,
      ...over,
    })
  }

  it.each([['a Pro', PRO_HELLO], ['a Max', MAX_HELLO]])('numbers every frame to %s with seq, restarting at each welcome; a round dial gets none', async (_, hello) => {
    const { session, port } = await connect(richHost())
    try {
      port.say({ ...hello })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await session.turnDone('a1')
      expect(port.sent[0].t).toBe('welcome')
      expect(port.seqs).toEqual(port.seqs.map((_, i) => i))   // 0 on the welcome, then 1, 2, ... with no hole
      port.say({ ...hello })   // the keepalive hello: a new welcome, the count starts over
      await vi.waitFor(() => expect(port.sent.filter((m) => m.t === 'welcome')).toHaveLength(2))
      expect(port.seqs[port.sent.findLastIndex((m) => m.t === 'welcome')]).toBe(0)
      port.sent.length = 0
      port.seqs.length = 0
      port.say({ t: 'hello', product: 'harness', mac: 'cc:dd', hw: 'round' })   // another device, no board
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      expect(port.seqs.every((q) => q === undefined)).toBe(true)
    } finally { await session.stop() }
  })

  // A Pro that has not taken the update still greets with its Inbox's keys (#5339): it gets the clock its Pets read,
  // and no screen is reported for it.
  it("an old Pro's hello: no screen, no recents, the clock", async () => {
    const seen: any[] = []
    const { session, port } = await connect(richHost({
      localClock: () => ({ offsetMin: 60, h24: true }),
      onDialStatus: (s) => seen.push(s),
    }))
    try {
      const base = {
        brightness: 80, character: 0, face: 720, muted: false, quiet: false, straightTitle: false,
        focusFace: false, scrollReversed: false, round: false, voiceLang: 'en',
      }
      port.say({ ...PRO_HELLO, recents: 'v1', clock: 'v1', settings: { ...base, screen: 'inbox' } })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await session.syncAgents()
      await settle()
      expect(port.types()).toContain('clock')
      expect(port.types()).not.toContain('recents')
      await vi.waitFor(() => expect(seen.at(-1)?.settings?.brightness).toBe(80))
      expect(seen.at(-1).settings).not.toHaveProperty('screen')
    } finally { await session.stop() }
  })

  // The computer unlocked (#5553): a Pro that says `wake: v1` is sent a bare wake; one that does not is sent nothing.
  describe('wake', () => {
    it('a Pro whose hello says wake v1 gets exactly one bare wake, numbered, and its greeting line names it', async () => {
      const log = vi.fn()
      const { session, port } = await connect(richHost({ log }))
      try {
        port.say({ ...PRO_HELLO, wake: 'v1' })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        expect(log.mock.calls.map(([line]) => line)).toContainEqual(expect.stringMatching(/ caps swarms,recap,activity,player,wake$/))
        expect(await session.wake()).toBe(true)
        expect(ofType(port, 'wake')).toStrictEqual([{ t: 'wake' }])
        expect(port.seqs[port.sent.findIndex((m) => m.t === 'wake')]).toEqual(expect.any(Number))
      } finally { await session.stop() }
    })

    it.each([['no wake', {}], ['wake v2', { wake: 'v2' }], ['wake true', { wake: true }]])('a Pro whose hello says %s gets nothing', async (_, extra) => {
      const log = vi.fn()
      const { session, port } = await connect(richHost({ log }))
      try {
        port.say({ ...PRO_HELLO, ...extra })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        expect(await session.wake()).toBe(false)
        expect(ofType(port, 'wake')).toEqual([])
        expect(log.mock.calls.map(([line]) => line).filter((line: string) => / caps .*\bwake\b/.test(line))).toEqual([])
      } finally { await session.stop() }
    })

    it('a hello again without it takes it away, and before any hello nothing is sent', async () => {
      const { session, port } = await connect(richHost())
      try {
        expect(await session.wake()).toBe(false)
        port.say({ ...PRO_HELLO, wake: 'v1' })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        port.say({ ...PRO_HELLO, mac: 'cc:dd' })
        await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(2))
        expect(await session.wake()).toBe(false)
        expect(ofType(port, 'wake')).toEqual([])
      } finally { await session.stop() }
    })
  })

  // The computer locked (#5553): a Pro that says `glass: v1` and `wake: v1` is sent a bare sleep, its glass turned off; one
  // that does not keeps its own idle sleep and is sent nothing: a glass slept with no wake would stay dark after unlock.
  describe('sleep', () => {
    it('a Pro whose hello says glass v1 and wake v1 gets exactly one bare sleep, numbered, and its greeting line names it', async () => {
      const log = vi.fn()
      const { session, port } = await connect(richHost({ log }))
      try {
        port.say({ ...PRO_HELLO, glass: 'v1', wake: 'v1' })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        expect(log.mock.calls.map(([line]) => line)).toContainEqual(expect.stringMatching(/ caps swarms,recap,activity,player,wake,glass$/))
        expect(await session.sleep()).toBe(true)
        expect(ofType(port, 'sleep')).toStrictEqual([{ t: 'sleep' }])
        expect(port.seqs[port.sent.findIndex((m) => m.t === 'sleep')]).toEqual(expect.any(Number))
      } finally { await session.stop() }
    })

    it.each([['no glass', {}], ['wake v1 alone', { wake: 'v1' }], ['glass v1 alone', { glass: 'v1' }], ['glass v2', { glass: 'v2', wake: 'v1' }], ['glass true', { glass: true, wake: 'v1' }]])('a Pro whose hello says %s gets nothing', async (_, extra) => {
      const log = vi.fn()
      const { session, port } = await connect(richHost({ log }))
      try {
        port.say({ ...PRO_HELLO, ...extra })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        expect(await session.sleep()).toBe(false)
        expect(ofType(port, 'sleep')).toEqual([])
        expect(log.mock.calls.map(([line]) => line).filter((line: string) => / caps .*\bglass\b/.test(line))).toEqual([])
      } finally { await session.stop() }
    })

    it('a hello again without it takes it away, and before any hello nothing is sent', async () => {
      const { session, port } = await connect(richHost())
      try {
        expect(await session.sleep()).toBe(false)
        port.say({ ...PRO_HELLO, glass: 'v1', wake: 'v1' })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        port.say({ ...PRO_HELLO, mac: 'cc:dd' })
        await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(2))
        expect(await session.sleep()).toBe(false)
        expect(ofType(port, 'sleep')).toEqual([])
      } finally { await session.stop() }
    })
  })

  // A Pro reads a JSON frame with no seq inside a numbered session as a restarted daemon's and drops the link
  // (pro_cable.c track_seq): one unnumbered frame from this daemon would take a linked Pro down for up to 2 s.
  describe('to a Pro, no frame goes unnumbered', () => {
    it('from the welcome on, through each push, answer, voice error and firmware offer, one more each', async () => {
      const row: NeedRow = { id: '0a1b2c3d', agentId: 'a1', engine: 'claude', text: 'Waiting · Merge it?', at: Date.now(),
        kind: 'card', act: '', where: 'Orca', newAt: performance.now(), takes: true }
      const rows = [row]
      const { session, port } = await connect(richHost({
        needRows: () => rows,
        firmwareFor: async () => ({ version: '9.9.9', image: Buffer.alloc(2048, 9), sha256: 'x'.repeat(64) }),
      }))
      const restores = (agentId: string) => ofType(port, 'summary').filter((m) => m.restore && m.agentId === agentId)
      try {
        port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.16', proto: 3, ...PRO, needs: 'v1' })
        await vi.waitFor(() => {
          expect(port.types()).toEqual(expect.arrayContaining(['welcome', 'agents.end', 'notif.replace', 'needs', 'fw.offer']))
          expect(restores('a1')).toHaveLength(1)
        })
        // The image's slices go as Fw frames among the JSON ones, and take no seq.
        port.say({ t: 'fw.accept' })
        await vi.waitFor(() => expect(port.frames.length).toBeGreaterThan(port.sent.length))
        port.say({ t: 'fw.error', message: 'no' })

        port.say({ t: 'agents.refresh' })
        await session.syncAgents(true)
        await session.syncMachines(true)
        await session.syncSwarms(true)
        await session.focusAgent('a2')
        await session.turnStarted('a1', 'Fix the login screen')
        await session.turnStep('a1', 'Reading the spec')
        await session.turnReply('a1', 'Writing the fix')
        await session.turnStats('a1', { commits: 1 })
        await session.summary('a1', 'Shipped.', 'Shipped the fix.')
        await session.turnDone('a1')
        await session.turnError('a2', 'The agent stopped.')
        await session.question('a1', 'q1', [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }])
        port.say({ t: 'question.read', agentId: 'a1', requestId: 'read-1' })
        port.say({ t: 'answer.reviewed', agentId: 'a1', requestId: 'send-1', token: 'stale', choices: [0] })
        await vi.waitFor(() => expect(port.types()).toEqual(expect.arrayContaining(['question.state', 'answer.receipt'])))
        await session.questionClose('a1', 'q1')
        rows.push({ ...row, id: 'w0000001', agentId: 'a2', engine: 'codex', text: 'Run the tests?', kind: 'wait', where: 'Ghostty' })
        await session.syncNeeds(true)
        await session.setSettings({ brightness: 40 })
        await session.toast({ kind: 'answer_here' })

        const live = port.seqs[port.sent.findLastIndex((m) => m.t === 'summary' && m.agentId === 'a1' && !m.restore)]!
        port.say({ t: 'resync', lost: [live, live] })
        await vi.waitFor(() => expect(restores('a1')).toHaveLength(2))
        port.say({ t: 'resync' })
        port.say({ t: 'voice.begin', uploadId: 'u1', carryId: 'missing' })
        for (const frame of heardClip()) port.pcm(frame)
        port.say({ t: 'voice.end' })
        await vi.waitFor(() => expect(port.types()).toContain('voice.error'))
        await vi.waitFor(() => expect(ofType(port, 'notif.replace')).toHaveLength(2))   // the resync's snapshot

        expect(port.types()).toEqual(expect.arrayContaining(['machines.end', 'swarms', 'focus', 'turn.started', 'turn.activity',
          'turn.stats', 'turn.done', 'turn.error', 'question', 'question.close', 'settings.set', 'toast']))
        expect(ofType(port, 'needs').length).toBeGreaterThanOrEqual(2)
        expect(port.sent[0].t).toBe('welcome')
        expect(port.seqs).toEqual(port.seqs.map((_, i) => i))   // 0 on the welcome, then every frame one more, none without
      } finally { await session.stop() }
    })

    it('as JSON is framed in one place, the send that numbers it', () => {
      const source = readFileSync(new URL('./cableSession.ts', import.meta.url), 'utf8')
      expect(source.match(/encodeCableFrame\(CableType\.Json\b/g)).toHaveLength(1)
    })
  })

  // A rebooted Pro's session_up drops what it held, the open list build too (#5197): a list sent before the welcome, or
  // split across one, lands torn, and the Pro's resync asks for every list again.
  describe('lists wait for the welcome, and a welcome never splits one', () => {
    const LISTS = ['agents.begin', 'agent', 'agents.end', 'machines.begin', 'machine', 'machines.end', 'swarms']

    /** Holds the write of the first `row` frame, as a USB write does, until `release`: the dial greets meanwhile. */
    function holdFirstRow(port: LoopbackPort, row: string) {
      let release!: () => void
      const gate = new Promise<void>((resolve) => { release = resolve })
      const held = { on: false, release: () => release() }
      const write = port.write.bind(port)
      port.write = async (bytes) => {
        await write(bytes)
        if (!held.on && port.sent.at(-1)?.t === row) { held.on = true; await gate }
      }
      return held
    }

    it('a list asked for before the hello goes after the welcome', async () => {
      const { session, port } = await connect(richHost())
      try {
        void session.syncAgents()
        void session.syncSwarms()
        await settle()
        expect(port.types()).toEqual([])
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        expect(port.sent[0].t).toBe('welcome')
      } finally { await session.stop() }
    })

    // The bound: a call joins the send of its kind still waiting, so what a burst asks for before a list's send starts
    // goes once. Swarms can go twice: swarms.list's own send starts behind the machine list, before the greeting and the
    // resync, which wait for that list, ask for theirs.
    it('a greeting with agents.list, machines.list, swarms.list and resync behind it sends machines and agents once, swarms at most twice', async () => {
      const { session, port } = await connect(richHost())
      try {
        port.say(PRO_HELLO)
        port.say({ t: 'agents.list' })
        port.say({ t: 'machines.list' })
        port.say({ t: 'swarms.list' })
        port.say({ t: 'resync' })
        // All of it in-memory sends: a few turns drain it, through the resync's last frame.
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        for (let i = 0; i < 3; i++) await settle()
        expect(ofType(port, 'machines.end')).toHaveLength(1)
        expect(ofType(port, 'agents.end')).toHaveLength(1)
        expect(ofType(port, 'swarms').length).toBeLessThanOrEqual(2)
      } finally { await session.stop() }
    })

    // A rebooted Pro greets as a keepalive, so its welcome cannot tell; its session_up, which drops the list it was building,
    // asks for machines.list then agents.list (pro_cable.c session_up), and machines.list is what cuts the stream.
    it.each([
      ['agents', 'agent', ['a1', 'a2']],
      ['machines', 'machine', ['m1', 'm2', 'm3']],
    ] as const)('a %s list in flight as a rebooted Pro asks for its lists stops, and goes whole once after', async (kind, row, ids) => {
      const machines: CableMachine[] = ids.map((id) => ({ id, name: id, state: 'ready', local: id === 'm1' }))
      const { session, port } = await connect(richHost(kind === 'machines' ? { listMachines: async () => ({ machines, source: 'backend' as const }) } : {}))
      try {
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await settle()
        // The write of the list's first row holds, as a USB write does, while the Pro reboots and greets again.
        const held = holdFirstRow(port, row)
        const from = port.sent.length
        const pushing = kind === 'agents' ? session.syncAgents(true) : session.syncMachines(true)
        await vi.waitFor(() => expect(held.on).toBe(true))
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(2))
        // The Pro's session_up runs on the welcome, so its asks come once that write is done.
        await settle()
        port.say({ t: 'machines.list' })
        port.say({ t: 'agents.list' })
        held.release()
        await pushing
        const welcome = port.sent.findLastIndex((m) => m.t === 'welcome')
        expect(welcome).toBeGreaterThan(from)
        const list = (m: Record<string, unknown>) => m.t === `${kind}.begin` || m.t === row || m.t === `${kind}.end`
        // Before the welcome: the stream it cut, never ended.
        expect(port.sent.slice(from, welcome).filter(list).map((m) => m.t)).toEqual([`${kind}.begin`, row])
        // After it: the whole list again, once.
        await vi.waitFor(() => expect(ofType(port, 'notif.replace').length).toBeGreaterThanOrEqual(2))
        for (let i = 0; i < 5; i++) await settle()
        expect(port.sent.slice(welcome).filter(list).map((m) => m.t)).toEqual([`${kind}.begin`, ...ids.map(() => row), `${kind}.end`])
        expect(port.sent.slice(welcome).filter((m) => m.t === row).map((m) => m.id)).toEqual(ids)
      } finally { await session.stop() }
    })

    // A Pro's keepalive (every 15 s) keeps the list it builds: its session_up returns before it drops anything
    // (pro_cable.c session_up), so a list in flight goes on, and goes once.
    it.each([
      ['agents', 'agent', ['a1', 'a2']],
      ['machines', 'machine', ['m1', 'm2', 'm3']],
    ] as const)('a Pro\'s keepalive hello lets a %s list in flight go on, sent once', async (kind, row, ids) => {
      const machines: CableMachine[] = ids.map((id) => ({ id, name: id, state: 'ready', local: id === 'm1' }))
      const { session, port } = await connect(richHost(kind === 'machines' ? { listMachines: async () => ({ machines, source: 'backend' as const }) } : {}))
      try {
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await settle()
        const held = holdFirstRow(port, row)
        const from = port.sent.length
        const pushing = kind === 'agents' ? session.syncAgents(true) : session.syncMachines(true)
        await vi.waitFor(() => expect(held.on).toBe(true))
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(2))
        held.release()
        await pushing
        for (let i = 0; i < 5; i++) await settle()
        const list = (m: Record<string, unknown>) => m.t === `${kind}.begin` || m.t === row || m.t === `${kind}.end`
        expect(port.sent.slice(from).filter(list).map((m) => m.t)).toEqual([`${kind}.begin`, ...ids.map(() => row), `${kind}.end`])
      } finally { await session.stop() }
    })

    // The Pro's ask reads the machines again. A read that fails leaves the list to the tick's poll: the key kept would name
    // the list the ask cut, and the poll would send nothing while the Pro holds none.
    it('a machine list a rebooted Pro\'s ask stopped, whose own push cannot read, goes at the next poll', async () => {
      const machines: CableMachine[] = ['m1', 'm2', 'm3'].map((id) => ({ id, name: id, state: 'ready', local: id === 'm1' }))
      let failing = false
      const { session, port } = await connect(richHost({
        listMachines: async () => {
          if (failing) { failing = false; throw new Error('backend unreachable') }
          return { machines, source: 'backend' as const }
        },
      }))
      try {
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await settle()
        const held = holdFirstRow(port, 'machine')
        const pushing = session.syncMachines(true)
        await vi.waitFor(() => expect(held.on).toBe(true))
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(2))
        // The Pro's session_up runs on the welcome, so its asks come once that write is done.
        await settle()
        port.say({ t: 'machines.list' })
        failing = true
        held.release()
        await pushing
        await vi.waitFor(() => expect(failing).toBe(false))
        for (let i = 0; i < 3; i++) await settle()
        const welcome = port.sent.findLastIndex((m) => m.t === 'welcome')
        const list = (m: Record<string, unknown>) => m.t === 'machines.begin' || m.t === 'machine' || m.t === 'machines.end'
        // The tick's poll is an unforced sync.
        await session.syncMachines()
        expect(port.sent.slice(welcome).filter(list).map((m) => m.t))
          .toEqual(['machines.begin', 'machine', 'machine', 'machine', 'machines.end'])
      } finally { await session.stop() }
    })

    // The agents' cut forgets its key too. A Pro whose agents.list is lost on the wire still holds none after the cut, and
    // the key kept would name the list cut: the tick's sync would send nothing.
    it('an agents list a rebooted Pro\'s ask stopped, its agents.list lost, goes at the next sync', async () => {
      const { session, port } = await connect(richHost())
      try {
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await settle()
        const held = holdFirstRow(port, 'agent')
        const pushing = session.syncAgents(true)
        await vi.waitFor(() => expect(held.on).toBe(true))
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(2))
        await settle()
        port.say({ t: 'machines.list' })
        held.release()
        await pushing
        for (let i = 0; i < 3; i++) await settle()
        const welcome = port.sent.findLastIndex((m) => m.t === 'welcome')
        const list = (m: Record<string, unknown>) => m.t === 'agents.begin' || m.t === 'agent' || m.t === 'agents.end'
        // The tick's sync is an unforced one.
        await session.syncAgents()
        expect(port.sent.slice(welcome).filter(list).map((m) => m.t)).toEqual(['agents.begin', 'agent', 'agent', 'agents.end'])
      } finally { await session.stop() }
    })

    // A round dial's welcome keeps the list it is building (cable_client.c session_up), and it greets every 15 s: its
    // keepalive lets a list in flight go on, and the list goes once.
    it.each([
      ['agents', 'agent', ['a1', 'a2']],
      ['machines', 'machine', ['m1', 'm2', 'm3']],
    ] as const)('a round dial\'s keepalive hello lets a %s list in flight go on, sent once', async (kind, row, ids) => {
      const ROUND_HELLO = { t: 'hello', product: 'harness', mac: 'cc:dd', fw: '0.1.15', hw: 'round' }
      const machines: CableMachine[] = ids.map((id) => ({ id, name: id, state: 'ready', local: id === 'm1' }))
      const { session, port } = await connect(richHost(kind === 'machines' ? { listMachines: async () => ({ machines, source: 'backend' as const }) } : {}))
      try {
        port.say(ROUND_HELLO)
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await settle()
        const held = holdFirstRow(port, row)
        const from = port.sent.length
        const pushing = kind === 'agents' ? session.syncAgents(true) : session.syncMachines(true)
        await vi.waitFor(() => expect(held.on).toBe(true))
        port.say(ROUND_HELLO)
        await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(2))
        held.release()
        await pushing
        for (let i = 0; i < 5; i++) await settle()
        const list = (m: Record<string, unknown>) => m.t === `${kind}.begin` || m.t === row || m.t === `${kind}.end`
        expect(port.sent.slice(from).filter(list).map((m) => m.t)).toEqual([`${kind}.begin`, ...ids.map(() => row), `${kind}.end`])
      } finally { await session.stop() }
    })

    // A dial that greets anew (here back on a new image, same port) has rebooted and drops rows it gets without a begin: its
    // list in flight stops at the welcome, and the greeting's own push is the one whole list after it, never the cut
    // stream's tail nor a send of its own beside that push. Each asks for its lists as its session starts (cable_client.c
    // and pro_cable.c session_up). The attach reads end before the cut stream's next row (quick) or after it (held): quick,
    // a re-send of the cut stream would start before the greeting's push asks, and could not join it; held, the dial's asks
    // would go while that push waits.
    it.each((['a round dial', 'a Pro'] as const).flatMap((device) => (['quick', 'held'] as const).flatMap((reading) => [
      [device, 'agents', reading, 'agent', ['a1', 'a2']] as const,
      [device, 'machines', reading, 'machine', ['m1', 'm2', 'm3']] as const,
    ])))('%s greeting anew stops a %s list in flight, and each list goes whole once after its welcome (reads %s)', async (device, kind, reading, row, ids) => {
      const hello = device === 'a Pro' ? { ...PRO_HELLO, fw: '0.1.25' } : { t: 'hello', product: 'harness', mac: 'cc:dd', fw: '0.1.15', hw: 'round' }
      const machines: CableMachine[] = ids.map((id) => ({ id, name: id, state: 'ready', local: id === 'm1' }))
      let reads = Promise.resolve()
      const { session, port } = await connect(richHost({
        onDialAttached: () => reads,
        ...(kind === 'machines' ? { listMachines: async () => ({ machines, source: 'backend' as const }) } : {}),
      }))
      try {
        port.say(hello)
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await settle()
        const held = holdFirstRow(port, row)
        const from = port.sent.length
        const pushing = kind === 'agents' ? session.syncAgents(true) : session.syncMachines(true)
        await vi.waitFor(() => expect(held.on).toBe(true))
        let readsDone!: () => void
        reads = new Promise<void>((resolve) => { readsDone = resolve })
        port.say({ ...hello, fw: '0.1.26' })
        await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(2))
        await settle()
        port.say({ t: 'machines.list' })
        port.say({ t: 'agents.list' })
        if (reading === 'quick') {
          readsDone()
          await settle()
        }
        held.release()
        await pushing
        readsDone()
        const welcome = port.sent.findLastIndex((m) => m.t === 'welcome')
        const list = (m: Record<string, unknown>) => m.t === `${kind}.begin` || m.t === row || m.t === `${kind}.end`
        expect(port.sent.slice(from, welcome).filter(list).map((m) => m.t)).toEqual([`${kind}.begin`, row])
        await vi.waitFor(() => expect(ofType(port, 'notif.replace').length).toBeGreaterThanOrEqual(2))
        for (let i = 0; i < 5; i++) await settle()
        expect(port.sent.slice(welcome).filter(list).map((m) => m.t)).toEqual([`${kind}.begin`, ...ids.map(() => row), `${kind}.end`])
        expect(['agents.end', 'machines.end'].map((t) => port.sent.slice(welcome).filter((m) => m.t === t).length)).toEqual([1, 1])
      } finally { await session.stop() }
    })

    // While a greeting waits for its attach reads, its push has not asked yet: what a Pro asks for meanwhile (its session_up's
    // machines.list and agents.list) is that push's to send, not a send of its own that goes ahead of it.
    it('a Pro\'s asks while its greeting\'s attach reads are held go once, in the greeting\'s push', async () => {
      let readsDone!: () => void
      const reads = new Promise<void>((resolve) => { readsDone = resolve })
      const { session, port } = await connect(richHost({ onDialAttached: () => reads }))
      try {
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(port.types()).toContain('welcome'))
        await settle()
        port.say({ t: 'machines.list' })
        port.say({ t: 'agents.list' })
        for (let i = 0; i < 5; i++) await settle()
        readsDone()
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        for (let i = 0; i < 5; i++) await settle()
        expect(['machines.end', 'swarms', 'agents.end', 'player.library'].map((t) => ofType(port, t).length)).toEqual([1, 1, 1, 1])
      } finally { await session.stop() }
    })

    // A greeting lasts past its lists: its restores and drawer follow them. A dial that reboots meanwhile greets as a keepalive
    // (the same mac and image) and asks for its lists again (pro_cable.c and cable_client.c session_up). Those asks follow a
    // welcome after the greeting's lists, which the reboot dropped: left to the greeting, the dial got neither list again.
    it.each(['a round dial', 'a Pro'] as const)('%s that reboots while it still greets, its lists already sent, is sent them again', async (device) => {
      const hello = device === 'a Pro' ? { ...PRO_HELLO, fw: '0.1.25' } : { t: 'hello', product: 'harness', mac: 'cc:dd', fw: '0.1.15', hw: 'round' }
      let restoresDone!: () => void
      const restores = new Promise<void>((resolve) => { restoresDone = resolve })
      const { session, port } = await connect(richHost({
        recentSummaries: async () => { await restores; return [] },
      }))
      try {
        port.say(hello)
        // The greeting's lists are out; its restores wait, and it still greets.
        await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
        await settle()
        port.say(hello)
        await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(2))
        await settle()
        port.say({ t: 'machines.list' })
        port.say({ t: 'agents.list' })
        for (let i = 0; i < 5; i++) await settle()
        restoresDone()
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        for (let i = 0; i < 5; i++) await settle()
        const welcome = port.sent.findLastIndex((m) => m.t === 'welcome')
        const after = (t: string) => port.sent.slice(welcome).filter((m) => m.t === t).length
        expect(after('machines.end')).toBeGreaterThanOrEqual(1)
        expect(port.sent.slice(welcome).filter((m) => m.t === 'agents.begin' || m.t === 'agent' || m.t === 'agents.end').map((m) => m.t))
          .toEqual(['agents.begin', 'agent', 'agent', 'agents.end'])
      } finally {
        restoresDone()
        await session.stop()
      }
    })

    // A Pro that says its boot hello twice: the second is a keepalive while the first still greets, and the asks of the
    // first welcome's session_up come after it. Before the greeting's push starts, those asks are that push's to answer.
    it('a Pro\'s second boot hello while its greeting\'s attach reads are held sends each list once', async () => {
      let readsDone!: () => void
      const reads = new Promise<void>((resolve) => { readsDone = resolve })
      const { session, port } = await connect(richHost({ onDialAttached: () => reads }))
      try {
        port.say(PRO_HELLO)
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(2))
        // The Pro's session_up runs on the welcome, so its asks come once that write is done.
        await settle()
        port.say({ t: 'machines.list' })
        await settle()
        port.say({ t: 'agents.list' })
        for (let i = 0; i < 5; i++) await settle()
        readsDone()
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        for (let i = 0; i < 5; i++) await settle()
        expect(['machines.end', 'swarms', 'agents.end', 'player.library', 'notif.replace'].map((t) => ofType(port, t).length))
          .toEqual([1, 1, 1, 1, 1])
      } finally {
        readsDone()
        await session.stop()
      }
    })

    // While a greeting waits for its attach reads, no list goes: its push follows and sends each whole (#5238). A tick inside
    // that wait sent the machines, the swarms and the library, and the push sent each again.
    it('a tick while a Pro\'s greeting\'s attach reads are held sends no list: each goes once, in the greeting\'s push', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
      let readsDone!: () => void
      const reads = new Promise<void>((resolve) => { readsDone = resolve })
      const { session, port } = await connect(richHost({ onDialAttached: () => reads }))
      try {
        port.say({ ...PRO_HELLO })
        await vi.waitFor(() => expect(port.types()).toContain('welcome'))
        await settle()
        port.say({ t: 'machines.list' })
        port.say({ t: 'agents.list' })
        await vi.advanceTimersByTimeAsync(1_000)
        for (let i = 0; i < 5; i++) await settle()
        expect(['machines.end', 'swarms', 'player.library'].map((t) => ofType(port, t).length)).toEqual([0, 0, 0])
        readsDone()
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        for (let i = 0; i < 5; i++) await settle()
        expect(['machines.end', 'swarms', 'agents.end', 'player.library'].map((t) => ofType(port, t).length))
          .toEqual([1, 1, 1, 1])
      } finally {
        readsDone()
        vi.useRealTimers()
        await session.stop()
      }
    })

    // The host's own changes inside that wait (a machine, a tab, the drawer) are the push's to say too.
    it('host syncs while a Pro\'s greeting\'s attach reads are held send nothing: each list and the drawer go once', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
      let readsDone!: () => void
      const reads = new Promise<void>((resolve) => { readsDone = resolve })
      const { session, port } = await connect(richHost({ onDialAttached: () => reads }))
      try {
        port.say({ ...PRO_HELLO })
        await vi.waitFor(() => expect(port.types()).toContain('welcome'))
        await settle()
        await session.syncMachines()
        await session.syncSwarms()
        await session.replaceNotifications()
        for (let i = 0; i < 5; i++) await settle()
        expect(['machines.end', 'swarms', 'notif.replace'].map((t) => ofType(port, t).length)).toEqual([0, 0, 0])
        readsDone()
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        for (let i = 0; i < 5; i++) await settle()
        expect(['machines.end', 'swarms', 'agents.end', 'notif.replace'].map((t) => ofType(port, t).length))
          .toEqual([1, 1, 1, 1])
      } finally {
        readsDone()
        vi.useRealTimers()
        await session.stop()
      }
    })

    // A drawer asked for inside that wait sends nothing, so it reads nothing either: the window's unread list is read once,
    // by the push.
    it('a drawer asked for while a greeting anew\'s attach reads are held reads no unread list', async () => {
      const listUnread = vi.fn(() => [{ agentId: 'a1', machineId: 'mac-local', question: false, text: 'Done' }])
      let reads = Promise.resolve()
      let readsDone = () => {}
      const { session, port } = await connect(richHost({ onDialAttached: () => reads, listUnread }))
      try {
        port.say({ ...PRO_HELLO, fw: '0.1.25' })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await settle()
        reads = new Promise<void>((resolve) => { readsDone = resolve })
        port.say({ ...PRO_HELLO, fw: '0.1.26' })
        await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(2))
        await settle()
        listUnread.mockClear()
        await session.replaceNotifications()
        expect(listUnread).toHaveBeenCalledTimes(0)
        readsDone()
        const welcome = port.sent.findLastIndex((m) => m.t === 'welcome')
        await vi.waitFor(() => expect(port.sent.slice(welcome).filter((m) => m.t === 'notif.replace')).toHaveLength(1))
        for (let i = 0; i < 5; i++) await settle()
        expect(listUnread).toHaveBeenCalledTimes(1)
        expect(port.sent.slice(welcome).filter((m) => m.t === 'notif.replace')).toHaveLength(1)
      } finally {
        readsDone()
        await session.stop()
      }
    })

    // A page of the library the Pro asks for inside that wait: the greeting's push reads the page asked for, so its one
    // library frame answers that ask.
    it('a library page a Pro asks for while its greeting\'s attach reads are held is answered once, by the push', async () => {
      let readsDone!: () => void
      const reads = new Promise<void>((resolve) => { readsDone = resolve })
      const { session, port } = await connect(richHost({ onDialAttached: () => reads }))
      try {
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(port.types()).toContain('welcome'))
        await settle()
        port.say({ t: 'player.library.get', offset: 20, request: 7 })
        for (let i = 0; i < 5; i++) await settle()
        expect(ofType(port, 'player.library')).toHaveLength(0)
        readsDone()
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        for (let i = 0; i < 5; i++) await settle()
        expect(ofType(port, 'player.library').map((m) => [m.request, m.offset])).toEqual([[7, 20]])
      } finally {
        readsDone()
        await session.stop()
      }
    })

    // A send whose read was under way as a Pro greeted anew on its port (back on a new image) went when that read ended,
    // inside the greeting's attach wait, and the push sent it again: the wait was checked as a send started, and after the
    // read for the agents alone (#4580). The library's key is cleared by the greeting, so even the tick's went (#5238).
    it.each(['machines.end', 'swarms', 'player.library', 'notif.replace'] as const)('a read under way as a Pro greets anew sends no %s while its attach reads are held, then one', async (frame) => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
      let hold = false
      let release: (() => void) | undefined
      const read = async (kinds: string[]) => {
        if (!hold || !kinds.includes(frame)) return
        hold = false
        await new Promise<void>((resolve) => { release = resolve })
      }
      let reads = Promise.resolve()
      let readsDone = () => {}
      const { session, port } = await connect(richHost({
        onDialAttached: () => reads,
        // The swarms of a dial that says members-v1 read the machines for their members' liveness.
        listMachines: async () => { await read(['machines.end', 'swarms']); return { machines: [LOCAL_ROW], source: 'backend' as const } },
        playerLibrary: async () => { await read(['player.library']); return library },
        listUnread: () => [{ agentId: 'a1', machineId: 'mac-local', question: false, text: 'Done' }],
        recentSummaries: async () => { await read(['notif.replace']); return [{ recap: 'r', text: 'b', fullText: answer }] },
      }))
      try {
        port.say({ ...PRO_HELLO, fw: '0.1.25' })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        for (let i = 0; i < 5; i++) await settle()
        hold = true
        const sync = frame === 'machines.end' ? session.syncMachines(true) : frame === 'swarms' ? session.syncSwarms(true)
          : frame === 'player.library' ? session.syncPlayerLibrary(true) : session.replaceNotifications()
        await vi.waitFor(() => expect(release).toBeDefined())
        reads = new Promise<void>((resolve) => { readsDone = resolve })
        port.say({ ...PRO_HELLO, fw: '0.1.26' })
        await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(2))
        const welcome = port.sent.findLastIndex((m) => m.t === 'welcome')
        const since = (t: string) => port.sent.slice(welcome).filter((m) => m.t === t).length
        release!()
        await sync
        for (let i = 0; i < 5; i++) await settle()
        expect(since(frame)).toBe(0)
        readsDone()
        await vi.waitFor(() => expect(since('notif.replace')).toBe(1))
        for (let i = 0; i < 5; i++) await settle()
        expect(since(frame)).toBe(1)
      } finally {
        readsDone()
        vi.useRealTimers()
        await session.stop()
      }
    })

    // A Pro rebooted with its port open, nothing in flight: its machines.list sends the machines, and its agents.list's push
    // must not send them again.
    it('a rebooted Pro\'s machines.list then agents.list, nothing in flight, sends the machines once', async () => {
      const { session, port } = await connect(richHost())
      try {
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await settle()
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(2))
        await settle()
        port.say({ t: 'machines.list' })
        await settle()
        port.say({ t: 'agents.list' })
        await vi.waitFor(() => expect(ofType(port, 'notif.replace')).toHaveLength(2))
        for (let i = 0; i < 5; i++) await settle()
        const welcome = port.sent.findLastIndex((m) => m.t === 'welcome')
        expect(port.sent.slice(welcome).filter((m) => m.t === 'machines.end')).toHaveLength(1)
      } finally { await session.stop() }
    })

    // A greeting anew whose push cannot read sends nothing after its welcome. The keys kept would name the lists sent before
    // the dial rebooted, and the tick's unforced syncs would send nothing while it holds none.
    it('a greeting anew whose push cannot read leaves every list to the next sync', async () => {
      let failing = false
      const { session, port } = await connect(richHost({
        listMachines: async () => {
          if (failing) { failing = false; throw new Error('backend unreachable') }
          return { machines: [LOCAL_ROW], source: 'backend' as const }
        },
      }))
      try {
        port.say({ ...PRO_HELLO, fw: '0.1.25' })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await settle()
        failing = true
        port.say({ ...PRO_HELLO, fw: '0.1.26' })
        await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(2))
        await vi.waitFor(() => expect(failing).toBe(false))
        for (let i = 0; i < 5; i++) await settle()
        const welcome = port.sent.findLastIndex((m) => m.t === 'welcome')
        // The tick's syncs are unforced.
        await session.syncMachines()
        await session.syncSwarms()
        await session.syncAgents()
        const after = (t: string) => port.sent.slice(welcome).filter((m) => m.t === t).length
        expect(['machines.end', 'swarms', 'agents.end'].map(after)).toEqual([1, 1, 1])
      } finally { await session.stop() }
    })

    // The rest the tick sends by what it last sent: the apps of a dial that says appFilter, its time. Kept, the apps' key
    // named the list before the reboot, and the time waited out its ten minutes.
    it('a greeting anew whose push cannot read leaves the apps and the time to the tick', async () => {
      let failing = false
      const apps = { shown: 'harness', apps: [{ id: 'harness', name: 'Harness', count: 2, waiting: 0, working: 0 }] }
      const { session, port } = await connect(richHost({
        listMachines: async () => {
          if (failing) { failing = false; throw new Error('backend unreachable') }
          return { machines: [LOCAL_ROW], source: 'backend' as const }
        },
        listAgentSnapshot: async () => ({ agents: AGENTS, tab: 't1', total: AGENTS.length, apps }),
        localClock: () => ({ offsetMin: 60, h24: true }),
      }))
      try {
        const hello = { ...PRO_HELLO, appFilter: 'v1', clock: 'v1' }
        port.say({ ...hello, fw: '0.1.25' })
        await vi.waitFor(() => expect(port.types()).toEqual(expect.arrayContaining(['apps', 'clock'])))
        await settle()
        failing = true
        port.say({ ...hello, fw: '0.1.26' })
        await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(2))
        await vi.waitFor(() => expect(failing).toBe(false))
        for (let i = 0; i < 5; i++) await settle()
        const welcome = port.sent.findLastIndex((m) => m.t === 'welcome')
        const after = (t: string) => port.sent.slice(welcome).filter((m) => m.t === t).length
        // The tick's syncs are unforced.
        await vi.waitFor(async () => {
          await session.syncAgents()
          await session['syncClock']()
          expect(['apps', 'clock'].map(after)).toEqual([1, 1])
        }, NEXT_TICKS)
      } finally { await session.stop() }
    })

    // A rebooted Pro's agents.list asks because it holds none, as a greeting does: a push of it that cannot read leaves the
    // lists to the tick too.
    it('a rebooted Pro\'s agents.list whose push cannot read leaves the agents to the next sync', async () => {
      let failing = false
      const { session, port } = await connect(richHost({
        listAgents: async () => {
          if (failing) { failing = false; throw new Error('registry unreadable') }
          return AGENTS
        },
      }))
      try {
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await settle()
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(2))
        await settle()
        port.say({ t: 'machines.list' })
        await settle()
        failing = true
        port.say({ t: 'agents.list' })
        await vi.waitFor(() => expect(failing).toBe(false))
        for (let i = 0; i < 5; i++) await settle()
        const welcome = port.sent.findLastIndex((m) => m.t === 'welcome')
        // The tick's sync is an unforced one.
        await session.syncAgents()
        expect(port.sent.slice(welcome).filter((m) => m.t === 'agents.end')).toHaveLength(1)
      } finally { await session.stop() }
    })

    // The drawer is such a push's last send, and the tick sends none: one that failed before it left the dial with no rows.
    it('a greeting anew whose push cannot read still sends the drawer, once', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
      let failing = false
      const { session, port } = await connect(richHost({
        listMachines: async () => {
          if (failing) { failing = false; throw new Error('backend unreachable') }
          return { machines: [LOCAL_ROW], source: 'backend' as const }
        },
        listUnread: () => [{ agentId: 'a1', machineId: 'mac-local', question: false, text: 'Done' }],
      }))
      try {
        port.say({ ...PRO_HELLO, fw: '0.1.25' })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await settle()
        failing = true
        port.say({ ...PRO_HELLO, fw: '0.1.26' })
        await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(2))
        await vi.waitFor(() => expect(failing).toBe(false))
        for (let i = 0; i < 3; i++) await vi.advanceTimersByTimeAsync(1_000)
        for (let i = 0; i < 5; i++) await settle()
        const welcome = port.sent.findLastIndex((m) => m.t === 'welcome')
        expect(port.sent.slice(welcome).filter((m) => m.t === 'notif.replace')).toHaveLength(1)
      } finally {
        vi.useRealTimers()
        await session.stop()
      }
    })

    it('a rebooted Pro\'s agents.list whose push cannot read still sends the drawer, once', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
      let failing = false
      const { session, port } = await connect(richHost({
        listAgents: async () => {
          if (failing) { failing = false; throw new Error('registry unreadable') }
          return AGENTS
        },
        listUnread: () => [{ agentId: 'a1', machineId: 'mac-local', question: false, text: 'Done' }],
      }))
      try {
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await settle()
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(2))
        await settle()
        port.say({ t: 'machines.list' })
        await settle()
        failing = true
        port.say({ t: 'agents.list' })
        await vi.waitFor(() => expect(failing).toBe(false))
        for (let i = 0; i < 3; i++) await vi.advanceTimersByTimeAsync(1_000)
        for (let i = 0; i < 5; i++) await settle()
        const welcome = port.sent.findLastIndex((m) => m.t === 'welcome')
        expect(port.sent.slice(welcome).filter((m) => m.t === 'notif.replace')).toHaveLength(1)
      } finally {
        vi.useRealTimers()
        await session.stop()
      }
    })

    // A machines.list whose own send cannot read sent nothing: the agents.list behind it sends the machines, as the key kept
    // names the list before the reboot and the poll would send nothing while the Pro holds none.
    it('a rebooted Pro\'s machines.list that cannot read leaves the machines to its agents.list', async () => {
      let failing = false
      const { session, port } = await connect(richHost({
        listMachines: async () => {
          if (failing) { failing = false; throw new Error('backend unreachable') }
          return { machines: [LOCAL_ROW], source: 'backend' as const }
        },
      }))
      try {
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await settle()
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(2))
        await settle()
        failing = true
        port.say({ t: 'machines.list' })
        await vi.waitFor(() => expect(failing).toBe(false))
        await settle()
        port.say({ t: 'agents.list' })
        await vi.waitFor(() => expect(ofType(port, 'notif.replace')).toHaveLength(2))
        for (let i = 0; i < 5; i++) await settle()
        const welcome = port.sent.findLastIndex((m) => m.t === 'welcome')
        const sent = () => port.sent.slice(welcome).filter((m) => m.t === 'machines.end')
        // In the agents.list's push, not 15 s later at the poll; and the poll, an unforced sync, sends them not again.
        expect(sent()).toHaveLength(1)
        await session.syncMachines()
        expect(sent()).toHaveLength(1)
      } finally { await session.stop() }
    })

    // One whose read fails while the agents.list behind it already pushes without them: the poll sends them.
    it('a rebooted Pro\'s machines.list that cannot read while its agents.list pushes leaves the machines to the poll', async () => {
      let gate: Promise<void> | undefined
      let fail!: () => void
      const { session, port } = await connect(richHost({
        listMachines: async () => {
          if (gate) {
            const held = gate
            gate = undefined
            await held
            throw new Error('backend unreachable')
          }
          return { machines: [LOCAL_ROW], source: 'backend' as const }
        },
      }))
      try {
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await settle()
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(2))
        await settle()
        gate = new Promise<void>((resolve) => { fail = resolve })
        port.say({ t: 'machines.list' })
        // Its send has started, and reads.
        await vi.waitFor(() => expect(gate).toBeUndefined())
        port.say({ t: 'agents.list' })
        await settle()
        fail()
        await vi.waitFor(() => expect(ofType(port, 'notif.replace')).toHaveLength(2))
        for (let i = 0; i < 5; i++) await settle()
        const welcome = port.sent.findLastIndex((m) => m.t === 'welcome')
        // The tick's poll is an unforced sync.
        await session.syncMachines()
        expect(port.sent.slice(welcome).filter((m) => m.t === 'machines.end')).toHaveLength(1)
      } finally { await session.stop() }
    })

    it('a port that closes before its welcome sends none of the lists it held, and the next port only its own', async () => {
      vi.useFakeTimers()
      onTestFinished(() => { vi.useRealTimers() })
      const ports: LoopbackPort[] = []
      const session = new CableSession(richHost(), tmpLog(), async (onData, onClosed) => {
        const next = new LoopbackPort(onData, onClosed)
        ports.push(next)
        return next
      })
      session.start()
      try {
        await vi.advanceTimersByTimeAsync(0)
        const held = Promise.all([session.syncAgents(true), session.syncSwarms(true), session.syncMachines(true)])
        await vi.advanceTimersByTimeAsync(0)
        await ports[0].close('unplugged')
        await held
        expect(ports[0].sent.filter((m) => LISTS.includes(m.t as string))).toEqual([])
        // The tick reopens a port 2 s after it last opened one.
        await vi.advanceTimersByTimeAsync(2_000)
        expect(ports).toHaveLength(2)
        ports[1].say(PRO_HELLO)
        await vi.advanceTimersByTimeAsync(0)
        expect(ports[1].sent[0].t).toBe('welcome')
        expect(['machines.end', 'swarms', 'agents.end'].map((t) => ofType(ports[1], t).length)).toEqual([1, 1, 1])
      } finally { await session.stop() }
    })
  })

  it('a dial that greets anew is shown the questions still open again, after the drawer that clears them', async () => {
    const { session, port } = await connect(richHost())
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await session.question('a1', 'q1', [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }])
      await session.question('a2', 'q2', [{ key: 'k', q: 'Closed?', options: ['yes'] }])
      await session.questionClose('a2', 'q2')
      port.sent.length = 0
      // It rebooted: its drawer and its questions were in its RAM, and the drawer it is sent replaces the whole of it.
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.1' })
      await vi.waitFor(() => expect(port.types()).toContain('question'))
      expect(port.types().indexOf('question')).toBeGreaterThan(port.types().indexOf('notif.replace'))
      expect(ofType(port, 'question')).toMatchObject([{ agentId: 'a1', id: 'q1' }])   // the closed one is not
    } finally { await session.stop() }
  })

  it('a dial that greets anew is asked each open question once, though its host asks them again as it arrives', async () => {
    const host = richHost()
    const { session, port } = await connect(host)
    const notice = [{ key: 'notice', q: 'Tests pass.', options: ['In Terminal'] }]
    const ask = [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }]
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await session.question('a1', 'shown:n1', notice)
      port.sent.length = 0
      // The devices ask each pending notice and wait again as a dial arrives (services/devices.ts `dialAttached`), and the
      // core its open questions: the dial beeps at every `question`, so each is one frame, after the drawer.
      host.onDialAttached = () => { void session.question('a1', 'shown:n1', notice); void session.question('a2', 'q2', ask) }
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.1' })
      await vi.waitFor(() => expect(port.types()).toContain('question'))
      await settle()
      expect(ofType(port, 'question')).toMatchObject([{ agentId: 'a1', id: 'shown:n1' }, { agentId: 'a2', id: 'q2' }])
      expect(port.types().indexOf('question')).toBeGreaterThan(port.types().indexOf('notif.replace'))
    } finally { await session.stop() }
  })

  it('a dial that greets anew is shown a notice whose turn ended, but not a question whose turn ended without a close', async () => {
    const { session, port } = await connect(richHost())
    const notice = [{ key: 'notice', q: 'Tests pass.', options: ['In Terminal'] }]
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await session.question('a1', 'q1', [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }])
      await session.question('a2', `${SHOWN_ONLY_PREFIX}n2`, notice)
      await session.turnDone('a1')
      await session.summary('a2', 'Done.', 'Done.')
      port.sent.length = 0
      // Nothing else asks a dial that greets again on the same desk: only its own walk does.
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.1' })
      // Asked in the order they came: by the notice, the question would be there too.
      await vi.waitFor(() => expect(port.types()).toContain('question'))
      await settle()
      expect(ofType(port, 'question')).toMatchObject([{ agentId: 'a2', id: `${SHOWN_ONLY_PREFIX}n2` }])
    } finally { await session.stop() }
  })

  it('a question the dial holds is not asked of it again, as the core asks it of devices that reconnect', async () => {
    const { session, port } = await connect(richHost())
    const ask = [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }]
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await session.question('a1', 'q1', ask)
      port.sent.length = 0
      await session.question('a1', 'q1', ask)
      expect(ofType(port, 'question')).toEqual([])
      // Another, or the same one after the other closed, is new to the dial.
      await session.question('a1', 'q2', ask)
      await session.questionClose('a1', 'q2')
      await session.question('a1', 'q1', ask)
      expect(ofType(port, 'question')).toMatchObject([{ agentId: 'a1', id: 'q2' }, { agentId: 'a1', id: 'q1' }])
    } finally { await session.stop() }
  })

  it('a question asked as a dial greets is still asked when the push fails', async () => {
    const host = richHost({ recentSummaries: async () => { throw new Error('history unreachable') } })
    const { session, port } = await connect(host)
    const ask = [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }]
    try {
      host.onDialAttached = () => { void session.question('a2', 'q2', ask) }
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' })
      await vi.waitFor(() => expect(ofType(port, 'question')).toMatchObject([{ agentId: 'a2', id: 'q2' }]))
    } finally { await session.stop() }
  })

  // A dial back on new firmware greets again inside its first greeting's wait. That greeting's end is not the last push:
  // the questions it asked went ahead of the drawer that clears them, and one asked meanwhile rang at once.
  it('a greeting inside another\'s wait asks each open question once, after the last push\'s drawer', async () => {
    const lands: Array<() => void> = []
    let holding = false
    const { session, port } = await connect(richHost({
      onDialAttached: () => holding ? new Promise<void>((resolve) => { lands.push(resolve) }) : undefined,
    }))
    const ask = [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }]
    try {
      port.say({ ...PRO_HELLO, fw: '0.1.25' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await session.question('a1', 'q1', ask)
      holding = true
      port.say({ ...PRO_HELLO, fw: '0.1.26' })
      await vi.waitFor(() => expect(lands).toHaveLength(1))
      port.say({ ...PRO_HELLO, fw: '0.1.27' })
      await vi.waitFor(() => expect(lands).toHaveLength(2))
      const welcome = port.sent.findLastIndex((m) => m.t === 'welcome')
      const since = () => port.sent.slice(welcome)
      lands[0]()
      for (let i = 0; i < 5; i++) await settle()
      // Asked while the second greeting still waits for its reads.
      await session.question('a2', 'q2', ask)
      for (let i = 0; i < 5; i++) await settle()
      expect(since().filter((m) => m.t === 'question')).toEqual([])
      lands[1]()
      await vi.waitFor(() => expect(since().filter((m) => m.t === 'question')).toHaveLength(2))
      for (let i = 0; i < 5; i++) await settle()
      const asked = since().filter((m) => m.t === 'question')
      expect(asked.filter((m) => m.id === 'q1')).toHaveLength(1)
      expect(asked.filter((m) => m.id === 'q2')).toHaveLength(1)
      const drawer = since().findIndex((m) => m.t === 'notif.replace')
      expect(drawer).toBeGreaterThanOrEqual(0)
      expect(since().findIndex((m) => m.t === 'question')).toBeGreaterThan(drawer)
    } finally { await session.stop() }
  })

  it('a drawer replaced without a question row carries it as one, and the dial is not asked it again', async () => {
    const { session, port } = await connect(richHost())
    const ask = [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }]
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await session.question('a1', 'q1', ask)
      await session.question('a2', 'q2', ask)
      port.sent.length = 0
      // A window's unread list that names a1's question keeps it on the dial; a2's goes back on it as a row of its own.
      // No ask: the dial beeps and wakes at each, and this list changes whenever the window reads or marks anything.
      await session.replaceNotifications([{ agentId: 'a1', machineId: 'm1', question: true, text: 'Ship it?' }])
      expect(port.types()).toEqual(['notif.replace'])
      expect(ofType(port, 'notif.replace')[0].items).toEqual([
        { agentId: 'a2', name: 'Device firmware voice', machine: '', summary: 'Ship it?', question: true },
        expect.objectContaining({ agentId: 'a1', question: true }),
      ])
      // Each is on the dial: the core asking again as the devices reconnect sends nothing.
      await session.question('a1', 'q1', ask)
      await session.question('a2', 'q2', ask)
      expect(port.types()).toEqual(['notif.replace'])
    } finally { await session.stop() }
  })

  it('an open question whose id the dial cannot keep is not carried as a row, nor asked again at each replace', async () => {
    const { session, port } = await connect(richHost())
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await session.question('x'.repeat(48), 'q1', [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }])
      port.sent.length = 0
      await session.replaceNotifications([])
      await session.replaceNotifications([])
      // The dial drops a question frame of that id: asking it again sent one for nothing at every change of the list.
      expect(port.types()).toEqual(['notif.replace', 'notif.replace'])
      expect(ofType(port, 'notif.replace')[0].items).toEqual([])
    } finally { await session.stop() }
  })

  it('a drawer that names an open question as news, or not at all, carries the question in its place', async () => {
    const { session, port } = await connect(richHost())
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await session.question('a1', 'q1', [{ key: 'k', q: 'Ship it?\nThe tests pass.', options: ['yes', 'no'] }])
      port.sent.length = 0
      // The window's mark for a1 turned into news: a drawer carries one row an agent, and the open question is that row.
      await session.replaceNotifications([{ agentId: 'a1', machineId: 'm1', question: false, text: 'The build passed, all green.' }])
      expect(port.types()).toEqual(['notif.replace'])
      expect(ofType(port, 'notif.replace')[0].items).toEqual([
        { agentId: 'a1', name: 'Fix login screen', machine: '', summary: 'Ship it? The tests pass.', question: true }])
      port.sent.length = 0
      // The person looked at a1 in the window: its mark is gone, its question is not.
      await session.replaceNotifications([])
      expect(port.sent).toEqual([{ t: 'notif.replace', items: [
        { agentId: 'a1', name: 'Fix login screen', machine: '', summary: 'Ship it? The tests pass.', question: true }] }])
    } finally { await session.stop() }
  })

  it('a drawer holds eight rows, open questions first: one past them comes back as a row, with no ring', async () => {
    const ask = [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }]
    const round = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' }
    const who = { name: '', machine: '' }   // q8 is on no list
    /** Nine questions rung live, then two changes of the window's list: what follows the drawers. */
    const afterDrawers = async (hello: Record<string, unknown>) => {
      const { session, port } = await connect(richHost())
      try {
        port.say(hello)
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        for (let i = 0; i < 9; i++) await session.question(`q${i}`, `id${i}`, ask)
        expect(ofType(port, 'question')).toHaveLength(9)
        port.sent.length = 0
        await session.replaceNotifications([{ agentId: 'b', machineId: 'm1', question: false, text: 'The build passed, all green.' }])
        await session.replaceNotifications([])
        expect(ofType(port, 'notif.replace')).toHaveLength(2)
        for (const drawer of ofType(port, 'notif.replace'))
          expect((drawer.items as Array<{ agentId: string }>).map((row) => row.agentId)).toEqual(['q0', 'q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7'])
        return port.sent.filter((m) => m.t !== 'notif.replace')
      } finally { await session.stop() }
    }
    // A dial that says questionTier: the ninth goes back on it as a row after each drawer, with no ring.
    const row = { t: 'question', agentId: 'q8', ...who, id: 'id8', tier: 'list', questions: [{ key: '', q: 'Ship it?', options: [] }] }
    expect(await afterDrawers({ ...round, questionTier: 'v1' })).toEqual([row, row])
    // An older round dial would ring, and so would one that says a tier this daemon does not know: neither is sent it.
    expect(await afterDrawers(round)).toEqual([])
    expect(await afterDrawers({ ...round, questionTier: 'v2' })).toEqual([])
    // A Pro mutes a question sent again by its id and words: the plain frame, its words as the ring had them.
    const plain = { t: 'question', agentId: 'q8', ...who, id: 'id8', questions: [{ key: '', q: 'Ship it?', options: [] }] }
    expect(await afterDrawers({ ...PRO_HELLO })).toEqual([plain, plain])
  })

  it('a held question past the drawer is never sent to a Pro, and goes back silent to a questionTier dial', async () => {
    const ask = [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }]
    const notice = [{ key: 'notice', q: 'Tests pass.', options: ['In Terminal'] }]
    const NID = `${SHOWN_ONLY_PREFIX}n1`
    const afterDrawers = async (hello: Record<string, unknown>) => {
      const { session, port } = await connect(richHost())
      try {
        port.say(hello)
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        for (let i = 0; i < 8; i++) await session.question(`q${i}`, `id${i}`, ask)
        await session.hold('h', NID, notice)          // restored after the devices process restarted: it rang before
        port.sent.length = 0
        await session.replaceNotifications([])
        await session.replaceNotifications([])
        for (const drawer of ofType(port, 'notif.replace'))
          expect((drawer.items as Array<{ agentId: string }>).map((row) => row.agentId)).not.toContain('h')
        return ofType(port, 'question').filter((m) => m.agentId === 'h')
      } finally { await session.stop() }
    }
    // A Pro mutes a repeat only by a hash in its RAM, which a restart of the computer cleared: the frame would beep.
    expect(await afterDrawers({ ...PRO_HELLO })).toEqual([])
    expect(await afterDrawers({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0', questionTier: 'v1' }))
      .toEqual([expect.objectContaining({ id: NID, tier: 'list' }), expect.objectContaining({ id: NID, tier: 'list' })])
  })

  it("a question the greeting's drawer carried was told: a later drawer that cuts it does not ring", async () => {
    const host = richHost()
    const { session, port } = await connect(host)
    const ask = [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }]
    const eight = ['q0', 'q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7']
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      for (let i = 0; i < 9; i++) await session.question(`q${i}`, `id${i}`, ask)
      host.listUnread = () => [{ agentId: 'q8', machineId: 'm1', question: true, text: 'Ship it?' }]
      port.sent.length = 0
      // It rebooted. Its drawer carries q8's question as the window's row; the walk rings the eight it does not carry.
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.1' })
      await vi.waitFor(() => expect(ofType(port, 'question')).toHaveLength(8))
      await settle()
      expect(ofType(port, 'question').map((m) => m.agentId)).toEqual(eight)
      port.sent.length = 0
      // Live: the drawer's eight rows are q0 to q7. q8 was shown as a row, so this older dial is not sent it again.
      await session.replaceNotifications([])
      expect(port.types()).toEqual(['notif.replace'])
      expect((port.sent[0].items as Array<{ agentId: string }>).map((item) => item.agentId)).toEqual(eight)
    } finally { await session.stop() }
  })

  it('a told question the dial lost, delivered again unchanged, follows the same rule and stays one small frame', async () => {
    const long = [{ key: 'k', q: `Ship  it?\n${'x'.repeat(6000)}`, options: ['yes', 'no'] }]
    const round = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' }
    const who = { name: 'Fix login screen', machine: '' }
    const again = async (hello: Record<string, unknown>) => {
      const { session, port } = await connect(richHost())
      try {
        port.say(hello)
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await session.question('a1', 'q1', long)      // rang
        await session.turnDone('a1')                  // its turn moved on without a close: no longer owed
        await session.replaceNotifications([])        // the drawer drops its row
        port.sent.length = 0
        await session.question('a1', 'q1', long)      // the core asks again as the devices reconnect
        await session.question('a1', 'q1', long)      // and again: the dial holds it now
        return port.sent
      } finally { await session.stop() }
    }
    const row = { t: 'question', agentId: 'a1', ...who, id: 'q1', tier: 'list', questions: [{ key: '', q: `Ship it? ${'x'.repeat(230)}`, options: [] }] }
    expect(await again({ ...round, questionTier: 'v1' })).toEqual([row])
    expect(Buffer.byteLength(JSON.stringify(row), 'utf8')).toBeLessThan(600)
    expect(await again(round)).toEqual([])
    expect(await again({ ...PRO_HELLO })).toEqual([{ t: 'question', agentId: 'a1', ...who, id: 'q1', questions: row.questions }])
  })

  it('a told question whose id the dial cannot keep is not given back, as a row or as the plain frame', async () => {
    const ask = [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }]
    const id48 = 'x'.repeat(48)
    for (const hello of [{ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0', questionTier: 'v1' }, { ...PRO_HELLO }]) {
      const { session, port } = await connect(richHost())
      try {
        port.say(hello)
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await session.question(id48, 'q1', ask)       // rung once, as at the base: told
        await session.replaceNotifications([])        // no row carries it
        port.sent.length = 0
        await session.question(id48, 'q1', ask)       // the core asks again as the devices reconnect
        await session.replaceNotifications([])
        expect(port.types()).toEqual(['notif.replace'])
      } finally { await session.stop() }
    }
  })

  it('an answerable question whose objects carry kilobytes beyond what the dial reads rings as one small frame', async () => {
    const q = 'Ship it?'
    const ask = [{ key: 'k', q, options: ['yes', 'no'], detail: 'x'.repeat(9000) }]
    const log = vi.fn()
    const { session, port } = await connect(richHost({ log }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      port.sent.length = 0
      await session.question('a1', 'q1', ask)
      const rung = ofType(port, 'question')
      expect(rung).toHaveLength(1)
      expect(Buffer.byteLength(JSON.stringify(rung[0]), 'utf8')).toBeLessThanOrEqual(CABLE_MAX_PAYLOAD)
      expect(rung[0].questions).toEqual([{ key: '', q: noticeSummary(q), options: [] }])
      expect(log.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('dropped'))).toEqual([])
    } finally { await session.stop() }
  })

  it('a question of an agent whose id the dial cannot keep is not rung, nor closed', async () => {
    const ask = [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }]
    const big = 'x'.repeat(9000)
    for (const hello of [{ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' },
      { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0', questionTier: 'v1' }, { ...PRO_HELLO }]) {
      const log = vi.fn()
      const { session, port } = await connect(richHost({ log }))
      try {
        port.say(hello)
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        port.sent.length = 0
        await session.question(big, 'q1', ask)
        await session.questionClose(big, 'q1')
        expect(ofType(port, 'question')).toEqual([])
        expect(ofType(port, 'question.close')).toEqual([])
        expect(log.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('dropped'))).toEqual([])
      } finally { await session.stop() }
    }
  })

  it('a question rung on a Pro and given back after it lost it carries the same words both times', async () => {
    const q = `Ship  it?\nThe  tests pass. ${'Étape très longue. '.repeat(20)}`
    const ask = [{ key: 'k', q, options: ['yes', 'no'] }]
    const { session, port } = await connect(richHost())
    try {
      port.say({ ...PRO_HELLO })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      port.sent.length = 0
      await session.question('a1', 'q1', ask)      // rung
      await session.turnDone('a1')                  // its turn moved on without a close: no longer owed
      await session.replaceNotifications([])        // the drawer drops its row
      await session.question('a1', 'q1', ask)       // the core asks again as the devices reconnect: the plain frame
      const words = ofType(port, 'question').map((m) => (m.questions as Array<{ q: string }>)[0].q)
      // The Pro mutes a repeat by a hash of the id and these words, and reads them as the drawer row shows them.
      expect(words).toEqual([noticeSummary(q), noticeSummary(q)])
    } finally { await session.stop() }
  })

  it('a Pro is never rung, given back or closed a question whose id it closes nothing by', async () => {
    const ask = [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }]
    // pro_cable.c ignores a question.close whose id is 64 bytes or more: a ring for it could never be closed.
    const asked = async (id: string) => {
      const { session, port } = await connect(richHost())
      try {
        port.say({ ...PRO_HELLO })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        port.sent.length = 0
        await session.question('a1', id, ask)
        await session.replaceNotifications([])        // no row of the window's carries it
        await session.questionClose('a1', id)
        return port.sent.filter((m) => m.t === 'question' || m.t === 'question.close' ||
          (m.t === 'notif.replace' && (m.items as unknown[]).length > 0)).map((m) => m.t)
      } finally { await session.stop() }
    }
    expect(await asked('é'.repeat(32))).toEqual([])   // 64 UTF-8 bytes, as the firmware's strlen counts them
    expect(await asked('\u0000ship')).toEqual([])     // cJSON keeps the NUL: strlen reads an empty id, which it ignores too
    expect(await asked('x'.repeat(63))).toEqual(['question', 'notif.replace', 'question.close'])
  })

  it('a refused question whose id is past the bound an answerable one has is not sent, nor filed as a row', async () => {
    const plan = [{ key: 'k', q: 'Approve this plan?', options: [] }]
    for (const hello of [{ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0', questionTier: 'v1' }, { ...PRO_HELLO }]) {
      const log = vi.fn()
      const { session, port } = await connect(richHost({ log }))
      try {
        port.say(hello)
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        port.sent.length = 0
        await session.question('a1', 'x'.repeat(8000), plan)
        await session.replaceNotifications([])
        await session.replaceNotifications([])
        expect(port.types()).toEqual(['notif.replace', 'notif.replace'])
        for (const drawer of ofType(port, 'notif.replace')) expect(drawer.items).toEqual([])
        expect(log.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('dropped'))).toEqual([])
      } finally { await session.stop() }
    }
  })

  it('the close of a question whose id no frame could carry is not sent', async () => {
    const log = vi.fn()
    const { session, port } = await connect(richHost({ log }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0', questionTier: 'v1' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await session.question('a1', 'q1', [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }])
      const big = 'x'.repeat(9000)
      await session.question('a1', big, [{ key: 'k', q: 'Approve this plan?', options: [] }])
      port.sent.length = 0
      await session.questionClose('a1', big)
      expect(port.sent).toEqual([])
      expect(log.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('dropped'))).toEqual([])
      await session.questionClose('a1', big)
      expect(port.sent).toEqual([])
    } finally { await session.stop() }
  })

  it('a question delivered again while its row is being written is sent once', async () => {
    const { session, port } = await connect(richHost())
    const ask = [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }]
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0', questionTier: 'v1' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      for (let i = 0; i < 9; i++) await session.question(`q${i}`, `id${i}`, ask)
      port.sent.length = 0
      // The core asks q8 again at the moment the walk's row for it is on its way out.
      const write = port.write.bind(port)
      let again: Promise<void> | undefined
      port.write = async (bytes) => {
        await write(bytes)
        if (!again && port.types().at(-1) === 'question') again = session.question('q8', 'id8', ask)
      }
      await session.replaceNotifications([])
      await again
      expect(ofType(port, 'question')).toEqual([expect.objectContaining({ agentId: 'q8', tier: 'list' })])
    } finally { await session.stop() }
  })

  it('the welcome says question.tier only to a dial that says questionTier v1', async () => {
    const round = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' }
    const features = async (hello: Record<string, unknown>) => {
      const { session, port } = await connect(richHost())
      try {
        port.say(hello)
        await vi.waitFor(() => expect(port.types()).toContain('welcome'))
        return ofType(port, 'welcome')[0].features as string[]
      } finally { await session.stop() }
    }
    expect(await features({ ...round, questionTier: 'v1' })).toContain('question.tier')
    for (const hello of [round, { ...round, questionTier: 'v2' }, { ...round, questionTier: 'V1' }, { ...round, questionTier: true }, { ...PRO_HELLO }])
      expect(await features(hello)).not.toContain('question.tier')
  })

  it('names questionTier in the greeting line', async () => {
    const log = vi.fn()
    const { session, port } = await connect(richHost({ log }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0', questionTier: 'v1' })
      await vi.waitFor(() => expect(log.mock.calls.map(([line]) => line)).toContainEqual(expect.stringMatching(/caps questionTier$/)))
    } finally { await session.stop() }
  })

  it('a drawer holds its questions before news: one it has room for is never asked again as the list changes', async () => {
    const { session, port } = await connect(richHost())
    const ask = [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }]
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      for (let i = 0; i < 8; i++) await session.question(`q${i}`, `id${i}`, ask)
      port.sent.length = 0
      // The window names q7's question after b's news: the eight rows hold the eight questions, and b's news gives way.
      const list = [{ agentId: 'b', machineId: 'm1', question: false, text: 'The build passed, all green.' },
        { agentId: 'q7', machineId: 'm1', question: true, text: 'Ship it?' }]
      await session.replaceNotifications(list)
      await session.replaceNotifications(list)
      expect(port.types()).toEqual(['notif.replace', 'notif.replace'])
      expect((ofType(port, 'notif.replace')[1].items as Array<{ agentId: string }>).map((row) => row.agentId))
        .toEqual(['q0', 'q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7'])
    } finally { await session.stop() }
  })

  it("a drawer row's words are the dial's own preview, so eight long rows stay one frame and a read row stays read", async () => {
    const { session, port } = await connect(richHost())
    const long = `Approve  this\n\nplan? ${'Étape très longue. '.repeat(300)}`
    // What the dial keeps of it (recap_preview): whitespace folded to one space, cut on a whole character at 239 bytes.
    let preview = ''
    for (const ch of long.split(/[ \t-\r]+/).filter(Boolean).join(' ')) {
      if (Buffer.byteLength(preview + ch, 'utf8') > 239) break
      preview += ch
    }
    preview = preview.trimEnd()
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await session.question('a0', 'id0', [{ key: 'k', q: long, options: ['yes', 'no'] }])
      port.sent.length = 0
      await session.replaceNotifications(Array.from({ length: 7 }, (_, i) =>
        ({ agentId: `w${i}`, machineId: 'm1', question: true, text: long })))
      expect(port.types()).toEqual(['notif.replace'])
      const items = ofType(port, 'notif.replace')[0].items as Array<{ agentId: string; summary: string }>
      expect(items.map((row) => row.agentId)).toEqual(['a0', 'w0', 'w1', 'w2', 'w3', 'w4', 'w5', 'w6'])
      for (const row of items) expect(row.summary).toBe(preview)
    } finally { await session.stop() }
  })

  it("a drawer row keeps its words' control characters, as the dial previews them, so a read question stays read", async () => {
    const { session, port } = await connect(richHost())
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      // Colored text: the dial filed the asked question with its escapes and bell (recap_preview folds only whitespace).
      await session.question('a0', 'id0', [{ key: 'k', q: '\u001b[1mShip\u001b[0m  it?\u0007\u007f', options: ['yes', 'no'] }])
      port.sent.length = 0
      await session.replaceNotifications([])
      expect(ofType(port, 'notif.replace')[0].items).toMatchObject([{ agentId: 'a0', summary: '\u001b[1mShip\u001b[0m it?\u0007\u007f' }])
    } finally { await session.stop() }
  })

  it('a replace overtaken by a newer one sends nothing: the newer carries each open question', async () => {
    let finish!: (value: Array<{ recap: string; text: string }>) => void
    const history = new Promise<Array<{ recap: string; text: string }>>(resolve => { finish = resolve })
    const host = richHost()
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await session.question('a1', 'q1', [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }])
      host.recentSummaries = () => history
      port.sent.length = 0
      const older = session.replaceNotifications([{ agentId: 'a2', machineId: 'm1', question: false, text: '' }])
      await session.replaceNotifications([])
      finish([{ recap: 'Old result.', text: 'Old result.' }]); await older
      expect(port.sent).toEqual([{ t: 'notif.replace', items: [
        { agentId: 'a1', name: 'Fix login screen', machine: '', summary: 'Ship it?', question: true }] }])
    } finally { await session.stop() }
  })

  it('answers agents.list with a drawer that carries each open question, and asks none', async () => {
    const { session, port } = await connect(richHost())
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await session.question('a1', 'q1', [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }])
      port.sent.length = 0
      port.say({ t: 'agents.list' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await settle()
      expect(ofType(port, 'notif.replace')[0].items).toMatchObject([{ agentId: 'a1', question: true, summary: 'Ship it?' }])
      expect(ofType(port, 'question')).toEqual([])
    } finally { await session.stop() }
  })

  it('a dial that greets anew with a drawer naming an open question is not asked it again', async () => {
    const host = richHost()
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await session.question('a1', 'q1', [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }])
      await session.question('a2', 'q2', [{ key: 'k', q: 'Merge it?', options: ['yes', 'no'] }])
      host.listUnread = () => [{ agentId: 'a1', machineId: 'm1', question: true, text: 'Ship it?' }]
      port.sent.length = 0
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.1' })
      await vi.waitFor(() => expect(port.types()).toContain('question'))
      await settle()
      expect(ofType(port, 'question')).toMatchObject([{ agentId: 'a2', id: 'q2' }])
    } finally { await session.stop() }
  })

  it.each([['a Pro', PRO_HELLO], ['a Max', MAX_HELLO]])('advertises resync in the welcome of %s only', async (_, hello) => {
    const { session, port } = await connect(richHost())
    try {
      port.say({ ...hello })
      await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(1))
      expect(ofType(port, 'welcome')[0].features).toContain('resync')
      port.sent.length = 0
      port.say({ t: 'hello', product: 'harness', mac: 'cc:dd', hw: 'round' })
      await vi.waitFor(() => expect(ofType(port, 'welcome')).toHaveLength(1))
      expect(ofType(port, 'welcome')[0].features).not.toContain('resync')
    } finally { await session.stop() }
  })

  it('answers resync with machines, swarms, agents and a drawer that carries the open questions, at most once per 2 s', async () => {
    const { session, port } = await connect(richHost())
    try {
      port.say({ ...PRO_HELLO })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await session.question('a1', 'q1', [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }])
      await session.question('a2', 'q2', [{ key: 'k', q: 'Closed?', options: ['yes'] }])
      await session.questionClose('a2', 'q2')
      // A notice stays on the dial after its turn ends, so a resync carries it too.
      await session.question('a3', `${SHOWN_ONLY_PREFIX}n3`, [{ key: 'notice', q: 'Tests pass.', options: ['In Terminal'] }])
      await session.summary('a3', 'Done.', 'Done.')
      port.sent.length = 0
      port.say({ t: 'resync' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      const types = port.types()
      for (const t of ['machines.begin', 'swarms', 'agents.begin', 'agents.end', 'notif.replace']) expect(types).toContain(t)
      // The closed one is not carried; the notice is. As rows: an ask would ring again what the dial already rang for.
      expect(ofType(port, 'notif.replace')[0].items).toMatchObject([
        { agentId: 'a1', question: true, summary: 'Ship it?' }, { agentId: 'a3', question: true, summary: 'Tests pass.' }])
      expect(ofType(port, 'question')).toEqual([])
      port.sent.length = 0
      port.say({ t: 'resync' })
      await settle()
      expect(port.sent).toEqual([])   // inside the window
    } finally { await session.stop() }
  })

  describe('a resync that names the seqs it lost', () => {
    const historyHost = () => richHost({ recentSummaries: async (id) => [{ recap: `${id} before`, text: `${id} before` }] })
    const restores = (port: LoopbackPort, agentId: string) => ofType(port, 'summary').filter((m) => m.restore && m.agentId === agentId)

    /** A Pro holding both agents' history, then a live summary of a1: the seqs a1's restore summary and that live summary
     *  went out with. */
    async function afterLiveSummary(host = historyHost()) {
      const { session, port } = await connect(host)
      port.say({ ...PRO_HELLO })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await vi.waitFor(() => { expect(restores(port, 'a1')).toHaveLength(1); expect(restores(port, 'a2')).toHaveLength(1) })
      await session.summary('a1', 'Shipped.', 'Shipped.')
      const seqOf = (restore: boolean) => port.seqs[port.sent.findLastIndex((m) => m.t === 'summary' && m.agentId === 'a1' && !m.restore === !restore)]!
      const restoreSeq = seqOf(true)
      const seq = seqOf(false)
      port.sent.length = 0
      port.seqs.length = 0
      return { session, port, seq, restoreSeq }
    }

    // #4771: the attach's restore summary lost on the USB path left the Pro on "z z z" for that agent.
    it.each([['its restore summary', true], ['its live summary', false]])("restores the history of the agent that lost %s, and no other's", async (_, restore) => {
      const { session, port, seq, restoreSeq } = await afterLiveSummary()
      const lost = restore ? restoreSeq : seq
      try {
        port.say({ t: 'resync', lost: [lost, lost] })
        await vi.waitFor(() => expect(restores(port, 'a1')).toMatchObject([{ recap: 'a1 before' }]))
        await settle()
        expect(restores(port, 'a2')).toEqual([])
      } finally { await session.stop() }
    })

    it('restores the agent once when a second resync names it while the first one is still reading its history', async () => {
      stillClock()
      let gate: Promise<void> | undefined
      let open!: () => void
      let reading = 0
      const { session, port, seq, restoreSeq } = await afterLiveSummary(richHost({ recentSummaries: async (id) => {
        if (id === 'a1' && gate) { reading++; await gate }
        return [{ recap: `${id} before`, text: `${id} before` }]
      } }))
      try {
        // A snapshot first, so the two below fall inside its 2 s window: its ring push would start a walk of its own.
        port.say({ t: 'resync' })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await settle()
        port.sent.length = 0
        port.seqs.length = 0
        gate = new Promise((resolve) => { open = resolve })
        port.say({ t: 'resync', lost: [seq, seq] })
        await vi.waitFor(() => expect(reading).toBe(1))
        port.say({ t: 'resync', lost: [restoreSeq, restoreSeq] })   // un-marks a1 under the walk that is reading it
        await settle()
        gate = undefined
        open()
        await vi.waitFor(() => expect(restores(port, 'a1')).toHaveLength(1))
        for (let i = 0; i < 5; i++) await settle()
        expect(restores(port, 'a1')).toHaveLength(1)
        expect(restores(port, 'a2')).toEqual([])
      } finally { await session.stop() }
    })

    it('remembers the last 256 summaries: an older one is past repair, however wide the range', async () => {
      const { session, port, seq } = await afterLiveSummary()
      try {
        for (let i = 0; i < 256; i++) await session.summary('a2', 'More.', 'More.')
        port.sent.length = 0
        port.seqs.length = 0
        port.say({ t: 'resync', lost: [seq, Number.MAX_SAFE_INTEGER] })
        await vi.waitFor(() => expect(restores(port, 'a2')).toHaveLength(1))
        await settle()
        expect(restores(port, 'a1')).toEqual([])
      } finally { await session.stop() }
    })

    it('forgets them at each welcome, as the count starts over', async () => {
      const { session, port, seq } = await afterLiveSummary()
      try {
        port.say({ ...PRO_HELLO })   // the keepalive hello: its welcome numbers the frames from 0 again
        await vi.waitFor(() => expect(port.types()).toContain('welcome'))
        await settle()
        port.sent.length = 0
        port.seqs.length = 0
        port.say({ t: 'resync', lost: [0, seq] })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await settle()
        expect(ofType(port, 'summary')).toEqual([])
      } finally { await session.stop() }
    })

    it('repairs its range inside the 2 s window, and does not repeat the snapshot', async () => {
      stillClock()
      const { session, port, seq } = await afterLiveSummary()
      try {
        port.say({ t: 'resync' })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await settle()
        port.sent.length = 0
        port.say({ t: 'resync', lost: [seq, seq] })
        await vi.waitFor(() => expect(restores(port, 'a1')).toHaveLength(1))
        await settle()
        expect(port.types()).toEqual(['summary'])
      } finally { await session.stop() }
    })

    // One frame lost brought everything again, all at once, on a link that had just dropped bytes: that reset Pros (#4851).
    describe('gets that again and nothing else', () => {
      /** What came again for the frame of kind `t` sent last, or for all from it on. */
      async function lostLast(t: string, act: (session: CableSession) => Promise<void> = async () => {}, onToEnd = false) {
        const { session, port } = await afterLiveSummary(richHost())
        await act(session)
        await settle()
        const at = port.sent.findLastIndex((m) => m.t === t), seq = port.seqs[at]!, frame = port.sent[at]
        const last = port.seqs.at(-1)!
        port.sent.length = 0
        port.seqs.length = 0
        port.say({ t: 'resync', lost: [seq, onToEnd ? last : seq] })
        for (let i = 0; i < 10; i++) await settle()
        const got = port.types()
        await session.stop()
        return { got, frame }
      }
      it.each<[string, (session: CableSession) => Promise<void>, string[]]>([
        ['swarms', (session) => session.syncSwarms(true), ['swarms']],
        // One row lost tears the whole list: the Pro lets go of all of it.
        ['agent', (session) => session.syncAgents(true), ['agents.begin', 'agent', 'agent', 'agents.end']],
        ['notif.replace', (session) => session.replaceNotifications(), ['notif.replace']],
        ['turn.done', (session) => session.turnDone('a1'), ['turn.done']],
        // Nothing hangs on these: the next one comes by itself.
        ['turn.activity', (session) => session.turnStep('a1', 'Read · notes.md'), []],
      ])('a %s', async (t, act, came) => {
        const { got } = await lostLast(t, act)
        expect(got.filter((one) => one !== 'focus')).toEqual(came)
      })

      it('never what is no longer so: a start whose turn is over by now', async () => {
        const { got } = await lostLast('turn.started', async (session) => { await session.turnStarted('a1'); await session.turnDone('a1') })
        expect(got).toEqual([])
      })

      it('all of several, each list once', async () => {
        const { got } = await lostLast('swarms', async (session) => { await session.syncSwarms(true); await session.syncAgents(true) }, true)
        expect(got.filter((one) => one !== 'focus')).toEqual(['swarms', 'agents.begin', 'agent', 'agent', 'agents.end'])
      })
    })

    it('that are no longer remembered gets everything', async () => {
      const { session, port, seq } = await afterLiveSummary(richHost())
      try {
        for (let i = 0; i < 256; i++) await session.turnError('a2', 'x')
        port.sent.length = 0
        port.say({ t: 'resync', lost: [seq, seq] })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        expect(port.types()).toContain('machines.begin')
      } finally { await session.stop() }
    })

    // Old firmware sends no `lost`; anything but two whole seqs, first to last, is read as none.
    it.each([
      ['no lost', () => undefined],
      ['a number', (s: number) => s],
      ['a string', (s: number) => `${s}`],
      ['one seq', (s: number) => [s]],
      ['three seqs', (s: number) => [s, s, s]],
      ['a negative seq', (s: number) => [-1, s]],
      ['from after to', (s: number) => [s + 1, s]],
      ['strings', (s: number) => [`${s}`, `${s}`]],
      ['fractions', (s: number) => [s - 0.5, s + 0.5]],
      ['a null', (s: number) => [null, s]],
    ])('answers a resync with %s as a resync without one, and restores nothing', async (_, lost) => {
      stillClock()
      const { session, port, seq } = await afterLiveSummary()
      try {
        port.say({ t: 'resync' })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await settle()
        const plain = port.types()
        port.sent.length = 0
        vi.setSystemTime(Date.now() + 2_001)
        port.say({ t: 'resync', lost: lost(seq) })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await settle()
        expect(port.types()).toEqual(plain)
        expect(ofType(port, 'summary')).toEqual([])
      } finally { await session.stop() }
    })
  })

  // #5173: the Pro's USB link drops frames (26 seq gaps and 23 corrupt frames on the Mac Studio's Pro in a day). A lost
  // voice answer left it on "Sending" for 65 s and then "No response yet", though the words had reached the agent.
  describe("a resync after a voice's answer", () => {
    const PIN: ReplyPin = { id: '0a1b2c3d', agentId: 'a1', engine: 'claude', session: 'claude:s-1', line: 'Merge it?', at: 1_700_000_000_000 }

    /** A Pro that said one voice and was answered, on a clock that moves only when the test moves it: that answer, and a
     *  full resync (past the 2 s window) that hands back the frames it brought for that voice. */
    async function answered(over: Partial<CableHost> = {}, begin: Record<string, unknown> = { agentId: 'a1' }) {
      vi.useFakeTimers({ toFake: ['Date', 'performance'] })
      onTestFinished(() => { vi.useRealTimers() })
      const lines: string[] = []
      const { session, port } = await connect(richHost({ log: (line) => lines.push(line), ...over }))
      onTestFinished(() => session.stop())
      port.say({ ...PRO_HELLO })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      port.say({ t: 'voice.begin', uploadId: 'v1', ...begin })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end', uploadId: 'v1' })
      await vi.waitFor(() => expect(port.sent.some((m) => m.uploadId === 'v1')).toBe(true))
      const answer = port.sent.find((m) => m.uploadId === 'v1')!
      await settle()
      const resync = async () => {
        vi.advanceTimersByTime(2_001)
        port.sent.length = 0
        port.say({ t: 'resync' })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await settle()
        return port.sent.filter((m) => m.uploadId === 'v1')
      }
      return { port, answer, resync, lines }
    }

    it('sends it again, once', async () => {
      const { answer, resync, lines } = await answered()
      expect(answer).toMatchObject({ t: 'voice.transcript', agentId: 'a1' })
      expect(await resync()).toEqual([answer])
      expect(lines.filter((l) => l === 'cable: voice result replayed')).toHaveLength(1)
      expect(await resync()).toEqual([])
    })

    it('does not send it once a newer voice began', async () => {
      const { port, resync } = await answered()
      port.say({ t: 'voice.begin', uploadId: 'v2', agentId: 'a1' })
      expect(await resync()).toEqual([])
    })

    it('does not send it 65 s on', async () => {
      const { resync } = await answered()
      vi.advanceTimersByTime(65_000)
      expect(await resync()).toEqual([])
    })

    // The card's Again, after "Didn't catch that", is drawn only once that error arrives.
    it('sends a Reply\'s "Didn\'t catch that" again', async () => {
      const { answer, resync } = await answered(
        { transcribe: async () => transcription(''), replyPin: () => ({ ok: true, pin: PIN, name: 'Fix login screen' }) },
        { agentId: 'a1', replyId: PIN.id })
      expect(answer).toEqual({ t: 'voice.error', message: "Didn't catch that", uploadId: 'v1' })
      expect(await resync()).toEqual([answer])
    })
  })

  it('a held question is read when its row is opened, and never asked: not as it is held, at a greeting, a drawer replace or a resync', async () => {
    const { session, port } = await connect(richHost())
    const notice = [{ key: 'notice', q: 'Tests pass.', options: ['In Terminal'] }]
    const NID = `${SHOWN_ONLY_PREFIX}n1`
    const asked = (agentId: string) => ofType(port, 'question').filter((m) => m.agentId === agentId)
    try {
      port.say({ ...PRO_HELLO })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      port.sent.length = 0
      await session.hold('a3', NID, notice)
      expect(port.sent).toEqual([])
      port.say({ t: 'question.read', agentId: 'a3', requestId: 'read-1' })
      await vi.waitFor(() => expect(ofType(port, 'question.state')).toHaveLength(1))
      expect(ofType(port, 'question.state')[0]).toMatchObject({ ok: true, id: NID, questions: [{ q: 'Tests pass.' }] })
      // A real question is the barrier at a greeting, which asks it again, so the held one would be asked by then.
      await session.question('a1', 'q1', [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }])
      // Rebooted on a new image: the same hello again is a keepalive, which asks nothing.
      port.say({ ...PRO_HELLO, fw: '1.0.1' })
      await vi.waitFor(() => expect(asked('a1')).toHaveLength(2))
      await settle()
      expect(asked('a3')).toEqual([])
      await session.replaceNotifications([{ agentId: 'a3', machineId: 'local', question: true, text: 'Tests pass.' }])
      // A resync's drawer carries the open questions as rows and asks none: the held one is a row there, never asked.
      const drawers = ofType(port, 'notif.replace').length
      port.say({ t: 'resync' })
      await vi.waitFor(() => expect(ofType(port, 'notif.replace')).toHaveLength(drawers + 1))
      expect(ofType(port, 'notif.replace')[drawers].items).toContainEqual(expect.objectContaining({ agentId: 'a3', question: true }))
      await settle()
      expect(asked('a3')).toEqual([])
      expect(session.owedQuestions()).toContainEqual(expect.objectContaining({ agentId: 'a3', id: NID, held: true }))
      await session.questionClose('a3', NID)
      expect(ofType(port, 'question.close')).toMatchObject([{ agentId: 'a3', id: NID }])
      port.say({ t: 'question.read', agentId: 'a3', requestId: 'read-2' })
      await vi.waitFor(() => expect(ofType(port, 'question.state')).toHaveLength(2))
      expect(ofType(port, 'question.state')[1]).toMatchObject({ ok: false })
    } finally { await session.stop() }
  })

  it('sends turn.stats only to a stats: turn-v1 device, and only when there is something to say', async () => {
    const { session, port } = await connect(richHost())
    try {
      port.say({ ...PRO_HELLO, stats: 'turn-v1' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      port.sent.length = 0
      await session.turnStats('a', {})
      expect(port.sent).toEqual([])
      await session.turnStats('a', { commits: 1 })
      expect(port.sent.map((m) => JSON.stringify(m))).toEqual(['{"t":"turn.stats","agentId":"a","commits":1}'])
      port.sent.length = 0
      await session.turnStats('a', { tokensIn: 5, tokensOut: 7 })
      expect(port.sent.map((m) => JSON.stringify(m))).toEqual(['{"t":"turn.stats","agentId":"a","tokensIn":5,"tokensOut":7}'])
      port.sent.length = 0
      port.say({ ...PRO_HELLO })   // a later hello that does not name it switches it off again
      await vi.waitFor(() => expect(port.types()).toContain('welcome'))
      port.sent.length = 0
      await session.turnStats('a', { commits: 1 })
      expect(port.sent).toEqual([])
    } finally { await session.stop() }
  })

  it('round hello gets no Pro fields', async () => {
    const { session, port } = await connect(richHost())
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      port.sent.length = 0
      // A turn with prose and tool cards, a summary carrying the whole answer, and a library request.
      await session.turnStarted('a1', 'Processing', 'Looking at the spec first')
      await session.turnStep('a1', 'Read · cableSession.ts')
      await session.summary('a1', 'r', 'b', 'alert', answer)
      port.say({ t: 'player.library.get', offset: 0, request: 1 }); await settle()
      await session.syncSwarms(true)

      // Byte-for-byte what main sent before the capabilities existed.
      expect(port.sent.map((m) => JSON.stringify(m))).toEqual([
        '{"t":"turn.started","agentId":"a1","text":"Processing"}',
        '{"t":"turn.activity","agentId":"a1","text":"Working"}',
        '{"t":"summary","agentId":"a1","name":"Fix login screen","engine":"claude","machine":"","recap":"r","text":"b","tier":"alert"}',
        '{"t":"swarms","selected":"t1","items":[{"id":"t1","name":"Tab 1","agents":2,"panes":2},{"id":"t2","name":"Tab 2","agents":1,"panes":1}],"tiles":[]}',
      ])
    } finally { await session.stop() }
  })

  it('round hello gets no Pro fields in the greeting or the restores either', async () => {
    const { session, port } = await connect(richHost())
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      expect(port.sent[0].features).toEqual(['voice.draft', 'agents.refresh', 'settings'])
      expect(port.types().some((t) => t.startsWith('player.'))).toBe(false)
      const text = port.sent.map((m) => JSON.stringify(m)).join('\n')
      for (const key of ['"full"', '"members"', '"agentIds"', '"step"', '"action"', '"elapsedSeconds"']) expect(text).not.toContain(key)
      expect(ofType(port, 'summary').filter((m) => m.restore).length).toBeGreaterThan(0)
    } finally { await session.stop() }
  })

  it('does not re-push swarms for a reorder a round dial cannot see', async () => {
    let swarms = swarmsOf([['a', 'b']])
    const { session, port } = await connect(makeHost({ listSwarms: () => swarms }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(ofType(port, 'swarms')).toHaveLength(1))
      swarms = swarmsOf([['b', 'a']])
      await session.syncSwarms()
      expect(ofType(port, 'swarms')).toHaveLength(1)
    } finally { await session.stop() }
  })

  it('pro hello gets steps', async () => {
    const { session, port } = await connect(richHost())
    try {
      port.say(PRO_HELLO)
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      port.sent.length = 0
      await session.turnStarted('a1', 'Processing', 'Looking at the spec first')
      await session.turnStep('a1', 'Read · cableSession.ts')
      expect(port.sent).toEqual([
        { t: 'turn.started', agentId: 'a1', text: 'Processing' },
        // The first activity right after the start: the latest paragraph the agent wrote.
        { t: 'turn.activity', agentId: 'a1', text: 'Processing', action: 'Looking at the spec first' },
        { t: 'turn.activity', agentId: 'a1', text: 'Working', action: 'Reading the spec', elapsedSeconds: 931 },
        { t: 'turn.activity', agentId: 'a1', text: '', step: 'Read · cableSession.ts' },
      ])
    } finally { await session.stop() }
  })

  it('turnReply sends the streamed paragraph as action to a steps-v1 device, clipped to a codepoint boundary', async () => {
    const { session, port } = await connect(richHost())
    try {
      port.say(PRO_HELLO)
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      port.sent.length = 0
      await session.turnReply('a1', 'Reading the spec')
      await session.turnReply('a1', 'é'.repeat(250))
      expect(port.sent[0]).toEqual({ t: 'turn.activity', agentId: 'a1', text: '', action: 'Reading the spec' })
      const action = port.sent[1].action as string
      expect(Buffer.byteLength(action, 'utf8')).toBeLessThanOrEqual(188)
      expect(action).toMatch(/^é+\u2026$/)
    } finally { await session.stop() }
  })

  it('turnReply tells a round device nothing', async () => {
    const { session, port } = await connect(richHost())
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      port.sent.length = 0
      await session.turnReply('a1', 'Reading the spec')
      expect(port.sent).toEqual([])
    } finally { await session.stop() }
  })

  it('pro hello keeps elapsed seconds and the action inside what the device accepts', async () => {
    const reading = { value: { text: 'Working', action: 'é'.repeat(300), elapsedSeconds: 2_592_001 } as { text: string; action?: string; elapsedSeconds?: number } }
    const { session, port } = await connect(richHost({ activitySnapshot: async () => reading.value }))
    try {
      port.say(PRO_HELLO)
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      port.sent.length = 0
      await session.turnStarted('a1')
      const act = port.sent.find((m) => m.t === 'turn.activity') as { action: string; elapsedSeconds?: number }
      expect(Buffer.byteLength(act.action)).toBeLessThanOrEqual(188)
      expect(act.action.endsWith('…')).toBe(true)
      expect(act).not.toHaveProperty('elapsedSeconds')
      for (const bad of [-1, 1.5, Number.NaN]) {
        port.sent.length = 0
        reading.value = { text: 'Working', elapsedSeconds: bad }
        await session.turnStarted('a1')
        expect(port.sent.find((m) => m.t === 'turn.activity')).toEqual({ t: 'turn.activity', agentId: 'a1', text: 'Working' })
      }
    } finally { await session.stop() }
  })

  it('discards the action and timer when a completed turn supersedes the read', async () => {
    let finish!: (value: { text: string; action: string; elapsedSeconds: number }) => void
    const { session, port } = await connect(richHost({ activitySnapshot: () => new Promise((resolve) => { finish = resolve }) }))
    try {
      port.say(PRO_HELLO)
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      port.sent.length = 0
      const pending = session.turnStarted('a1'); await settle()
      await session.turnDone('a1')
      finish({ text: 'Working', action: 'Read · old.ts', elapsedSeconds: 100 }); await pending
      expect(port.sent.some((m) => m.t === 'turn.activity')).toBe(false)
    } finally { await session.stop() }
  })

  it('round hello reads the footer through activityText, whatever activitySnapshot does', async () => {
    const snapshot = vi.fn(async () => { throw new Error('UNKNOWN_QUERY') })
    const { session, port } = await connect(makeHost({ activityText: async () => 'Reading', activitySnapshot: snapshot }))
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      port.sent.length = 0
      await session.turnStarted('a1', 'Processing')
      expect(port.sent).toEqual([{ t: 'turn.started', agentId: 'a1', text: 'Processing' }, { t: 'turn.activity', agentId: 'a1', text: 'Reading' }])
      expect(snapshot).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })

  it('pro hello drops the full text rather than send a summary over the frame cap', async () => {
    const { session, port } = await connect(richHost())
    try {
      port.say(PRO_HELLO)
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await session.summary('a1', 'r', 'x'.repeat(7_900), 'alert', 'y'.repeat(1_000))
      const frame = ofType(port, 'summary').at(-1)!
      expect(frame.text).toBe('x'.repeat(7_900))
      expect(frame).not.toHaveProperty('full')
      expect(port.closedWith).toBeNull()
    } finally { await session.stop() }
  })

  it('pro hello drops the full text of a restore that would not fit', async () => {
    const { session, port } = await connect(richHost({ recentSummaries: async () => [{ recap: 'r', text: 'x'.repeat(7_900), fullText: 'y'.repeat(1_000) }] }))
    try {
      port.say(PRO_HELLO)
      await vi.waitFor(() => expect(ofType(port, 'summary').filter((m) => m.restore).length).toBeGreaterThan(0))
      expect(ofType(port, 'summary').filter((m) => m.restore)[0]).not.toHaveProperty('full')
      expect(port.closedWith).toBeNull()
    } finally { await session.stop() }
  })

  it('pro hello does not wait on the host for an answer the card did not carry', async () => {
    const { session, port } = await connect(richHost({ recentSummaries: () => new Promise(() => {}) }))
    try {
      port.say(PRO_HELLO)
      await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
      const before = Date.now()
      await session.summary('a1', 'r', 'b')
      expect(Date.now() - before).toBeLessThan(3_000)
      expect(ofType(port, 'summary').at(-1)).not.toHaveProperty('full')
    } finally { await session.stop() }
  }, 10_000)

  it('pro hello caps tabs and ids to what the device holds, and stays under the byte and token limits', async () => {
    const tabs = Array.from({ length: 30 }, (_, t) => Array.from({ length: 40 }, (_, i) => `t${t}-${i}`))
    const swarms = { ...swarmsOf(tabs), selected: 't28' }
    const { session, port } = await connect(makeHost({ listSwarms: () => swarms, describe: (id) => ({ name: id, engine: 'claude', machine: 'M' }) }))
    try {
      port.say(PRO_HELLO)
      await vi.waitFor(() => expect(ofType(port, 'swarms')).toHaveLength(1))
      const frame = ofType(port, 'swarms')[0] as { selected: string; items: Array<{ id: string; agentIds?: string[] }> }
      expect(Buffer.byteLength(JSON.stringify(frame))).toBeLessThanOrEqual(8192 - 256)
      expect(jsonTokens(frame)).toBeLessThanOrEqual(480)
      expect(frame.selected).toBe('t28')
      expect(frame.items.length).toBeLessThanOrEqual(24)
      expect(frame.items.some((i) => i.id === 't28')).toBe(true)
      for (const i of frame.items) expect((i.agentIds ?? []).length).toBeLessThanOrEqual(24)
    } finally { await session.stop() }
  })

  it('pro hello gets full recap', async () => {
    const { session, port } = await connect(richHost())
    try {
      port.say(PRO_HELLO)
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await session.summary('a1', 'Kết quả', 'Kết quả', 'alert', answer)
      const frame = ofType(port, 'summary').at(-1) as { full: string }
      expect(frame.full.length).toBeLessThanOrEqual(1200)
      expect(Buffer.byteLength(frame.full)).toBeLessThanOrEqual(3600)
      expect(frame.full.endsWith('…')).toBe(true)
      expect(frame.full).not.toContain('*')
      expect(frame.full.startsWith('Kết quả từ0 từ1')).toBe(true)
      // `recap` and `text` are what a round dial gets, unchanged.
      expect(frame).toMatchObject({ recap: 'Kết quả', text: 'Kết quả' })
      for (const f of port.frames) expect(f.length).toBeLessThanOrEqual(CABLE_MAX_FRAME)
    } finally { await session.stop() }
  })

  it('pro hello reads the whole answer from the host when the card did not carry it', async () => {
    const { session, port } = await connect(richHost({ recentSummaries: async () => [{ recap: 'r', text: 'b', fullText: 'The complete answer.' }] }))
    try {
      port.say(PRO_HELLO)
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await session.summary('a1', 'r', 'b')
      expect(ofType(port, 'summary').at(-1)).toMatchObject({ full: 'The complete answer.' })
      // A stored turn that is not this one is not this one's answer.
      await session.summary('a1', 'r', 'another body')
      expect(ofType(port, 'summary').at(-1)).not.toHaveProperty('full')
    } finally { await session.stop() }
  })

  it('pro hello carries full on restores and omits it when there is no text', async () => {
    const history = [{ recap: 'r', text: 'b', fullText: answer }, { recap: 'old', text: 'old' }]
    const { session, port } = await connect(richHost({ recentSummaries: async () => history }))
    try {
      port.say(PRO_HELLO)
      await vi.waitFor(() => expect(ofType(port, 'summary').filter((m) => m.restore).length).toBeGreaterThan(1))
      const restores = ofType(port, 'summary').filter((m) => m.restore) as Array<{ recap: string; full?: string }>
      expect(restores.find((m) => m.recap === 'r')!.full!.endsWith('…')).toBe(true)
      expect(restores.find((m) => m.recap === 'old')).not.toHaveProperty('full')
      for (const f of port.frames) expect(f.length).toBeLessThanOrEqual(CABLE_MAX_FRAME)
    } finally { await session.stop() }
  })

  describe('a key in the long text', () => {
    // Joined at run time: GitHub's push protection rejects a token-shaped literal.
    const fake = (...parts: string[]) => parts.join('')
    const KEY = fake('sk-', 'F4keKey0'.repeat(4))
    const leaks = (text: string, key: string) => Array.from({ length: key.length - 5 }, (_, i) => key.slice(i, i + 6)).some((part) => text.includes(part))
    // As the recaps process stores a full text: cut at its byte cap with `…`. The blank lines between fold to one space
    // in the long text, so its end shows there.
    const atCap = (before: string, end: string) => {
      const text = before + '\n'.repeat(FULL_TEXT_MAX_BYTES - Buffer.byteLength(before + end)) + end
      expect(Buffer.byteLength(text)).toBe(FULL_TEXT_MAX_BYTES)
      return text
    }
    const fullOf = (port: LoopbackPort) => (ofType(port, 'summary').at(-1) as { full?: string }).full

    it('a card\'s full text at its 8192 B cap ending mid-key: the long text holds no fragment', async () => {
      const { session, port } = await connect(richHost())
      try {
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await session.summary('a1', 'r', 'b', 'alert', atCap(`Use ${KEY} for staging.`, `${KEY.slice(0, 7)}…`))
        expect(fullOf(port)).toBe('Use [secret] for staging.…')
        expect(leaks(fullOf(port)!, KEY)).toBe(false)
      } finally { await session.stop() }
    })

    it('a summary with a key still gets its long text from the stored turn', async () => {
      const text = `Set ${KEY} in the env.`
      // The host reads its stored turn back masked (FleetRouter.recentSummaries).
      const stored = { recap: 'r', text: maskRecapText(text), fullText: maskFullText(`Set ${KEY} in the env, then restart.`) }
      const { session, port } = await connect(richHost({ recentSummaries: async () => [stored] }))
      try {
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        await session.summary('a1', 'r', text)
        expect(fullOf(port)).toBe('Set [secret] in the env, then restart.')
      } finally { await session.stop() }
    })

    it('a restored long text is masked once', async () => {
      // Its first pass drops the cut ` a`, which leaves the text still at its cap: a second pass would drop `line` too.
      const raw = atCap('The answer.', 'Its last line a…')
      const once = deriveLongRecap(maskFullText(raw))
      expect(once).toBe('The answer. Its last line…')
      expect(deriveLongRecap(maskFullText(maskFullText(raw)))).not.toBe(once)
      const stored = { recap: 'r', text: 'b', fullText: maskFullText(raw) }
      const { session, port } = await connect(richHost({ recentSummaries: async () => [stored] }))
      try {
        port.say(PRO_HELLO)
        await vi.waitFor(() => expect(ofType(port, 'summary').some((m) => m.restore)).toBe(true))
        expect(ofType(port, 'summary').find((m) => m.restore)).toMatchObject({ full: once })
        await session.summary('a1', 'r', 'b')
        expect(fullOf(port)).toBe(once)
        // The core attaches the stored copy as it was written.
        await session.summary('a1', 'r', 'b', 'alert', raw)
        expect(fullOf(port)).toBe(once)
      } finally { await session.stop() }
    })
  })

  it('pro hello gets members', async () => {
    const away: CableMachine = { id: 'm2', name: "Diego's Mac", state: 'offline', local: false }
    const who: Record<string, { name: string; engine: string; machine: string }> = {
      mine: { name: 'Devin', engine: 'claude', machine: LOCAL_ROW.name },
      far: { name: 'Stylist', engine: 'codex', machine: "Diego's Mac" },
    }
    const swarms = swarmsOf([['mine', 'far', 'ghost']])
    const { session, port } = await connect(makeHost({
      listSwarms: () => swarms,
      listMachines: async () => ({ machines: [LOCAL_ROW, away], source: 'backend' as const }),
      describe: (id) => who[id],
    }))
    try {
      port.say(PRO_HELLO)
      await vi.waitFor(() => expect(ofType(port, 'swarms')).toHaveLength(1))
      const item = (ofType(port, 'swarms')[0] as { items: Array<Record<string, unknown>> }).items[0]
      expect(item.agentIds).toEqual(['mine', 'far', 'ghost'])
      // An id nobody has heard of has no entry; the rest say where they live, and whether that is reachable.
      expect(item.members).toEqual([
        { id: 'mine', name: 'Devin', engine: 'claude', machine: LOCAL_ROW.name, online: true },
        { id: 'far', name: 'Stylist', engine: 'codex', machine: "Diego's Mac", online: false },
      ])
    } finally { await session.stop() }
  })

  it('pro hello sends every tab its ids, and a plain hello none', async () => {
    const swarms = swarmsOf([['a', 'b'], ['c']])
    const pro = await connect(makeHost({ listSwarms: () => swarms }))
    pro.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', swarms: 'members-v1' })
    await vi.waitFor(() => expect(ofType(pro.port, 'swarms')).toHaveLength(1))
    expect((ofType(pro.port, 'swarms')[0] as { items: Array<{ id: string; agentIds: string[] }> }).items.map((i) => [i.id, i.agentIds]))
      .toEqual([['t1', ['a', 'b']], ['t2', ['c']]])
    await pro.session.stop()
    const plain = await connect(makeHost({ listSwarms: () => swarms }))
    plain.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(ofType(plain.port, 'swarms')).toHaveLength(1))
    expect((ofType(plain.port, 'swarms')[0] as { items: Array<Record<string, unknown>> }).items)
      .toEqual([{ id: 't1', name: 'Tab 1', agents: 2, panes: 2 }, { id: 't2', name: 'Tab 2', agents: 1, panes: 1 }])
    await plain.session.stop()
  })

  it('a capability is a positive string match: anything else is off', async () => {
    for (const value of [undefined, '', 'members-v2', 1, true, ['members-v1']]) {
      const { session, port } = await connect(makeHost({ listSwarms: () => swarmsOf([['a']]) }))
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', swarms: value })
      await vi.waitFor(() => expect(ofType(port, 'swarms')).toHaveLength(1))
      expect((ofType(port, 'swarms')[0] as { items: Array<Record<string, unknown>> }).items[0]).not.toHaveProperty('agentIds')
      await session.stop()
    }
  })

  it('keeps the swarms frame under the cap, shrinking members, then ids, then to the selected tab', async () => {
    const tabs = Array.from({ length: 24 }, (_, t) => Array.from({ length: 24 }, (_, i) => uuid(t * 100 + i)))
    const swarms = { ...swarmsOf(tabs), selected: 't6' }
    const describe = (id: string) => ({ name: `name of ${id}`.padEnd(60, 'x'), engine: 'claude', machine: 'A machine with a long name' })
    const { session, port } = await connect(makeHost({ listSwarms: () => swarms, describe }))
    try {
      port.say(PRO_HELLO)
      await vi.waitFor(() => expect(ofType(port, 'swarms')).toHaveLength(1))
      const frame = ofType(port, 'swarms')[0] as { items: Array<{ id: string; agents: number; agentIds?: string[]; members?: unknown[] }> }
      for (const f of port.frames) expect(f.length).toBeLessThanOrEqual(CABLE_MAX_FRAME)
      expect(frame.items).toHaveLength(24)
      expect(frame.items.every((i) => i.members === undefined)).toBe(true)
      expect(frame.items.find((i) => i.id === 't6')!.agentIds).toEqual(tabs[5])
      expect(frame.items.find((i) => i.id === 't7')!.agentIds).toBeUndefined()
      expect(frame.items.find((i) => i.id === 't7')!.agents).toBe(24)
      expect(port.closedWith).toBeNull()
    } finally { await session.stop() }
  })

  it('a Pro with no window gets an empty swarms frame and logs no trim', async () => {
    const lines: string[] = []
    const { session, port } = await connect(makeHost({ log: (l) => lines.push(l) }))
    try {
      port.say(PRO_HELLO)
      await vi.waitFor(() => expect(ofType(port, 'swarms')).toHaveLength(1))
      expect(ofType(port, 'swarms')[0]).toMatchObject({ selected: '', items: [], tiles: [] })
      expect(lines.filter((l) => l.includes('too large'))).toEqual([])
    } finally { await session.stop() }
  })

  it("drops the tiles before the other tabs' ids, so a Pro places every tab's agents (decision 11)", async () => {
    const tabs = Array.from({ length: 8 }, (_, t) => Array.from({ length: 20 }, (_, i) => uuid(t * 100 + i)))
    const tiles = Array.from({ length: 24 }, (_, k) => {
      const x1 = (k % 6) * 166
      const y1 = Math.floor(k / 6) * 250
      return { x1, y1, x2: x1 + 166, y2: y1 + 250, agentId: k < 20 ? tabs[0][k] : '' }
    })
    const lines: string[] = []
    const host = makeHost({ listSwarms: () => ({ ...swarmsOf(tabs), tiles }), log: (l) => lines.push(l) })
    const pro = await connect(host)
    try {
      pro.port.say(PRO_HELLO)
      await vi.waitFor(() => expect(ofType(pro.port, 'swarms')).toHaveLength(1))
      const frame = ofType(pro.port, 'swarms')[0] as { items: Array<{ agentIds?: string[] }>; tiles: unknown[] }
      expect(frame.items.map((i) => i.agentIds)).toEqual(tabs)
      expect(frame.tiles).toEqual([])
      expect(jsonTokens(frame)).toBeLessThanOrEqual(480)
      const flat = tiles.map((t) => ({ x1: t.x1, y1: t.y1, x2: t.x2, y2: t.y2, a: t.agentId }))
      expect(jsonTokens({ ...frame, tiles: flat })).toBeGreaterThan(480)
      expect(lines.some((l) => l.includes('swarms too large for one frame — tiles dropped'))).toBe(true)
      expect(lines.filter((l) => l.includes('ids of the other tabs'))).toEqual([])
    } finally { await pro.session.stop() }
    const plain = await connect(host)
    try {
      plain.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(ofType(plain.port, 'swarms')).toHaveLength(1))
      const frame = ofType(plain.port, 'swarms')[0] as { items: Array<Record<string, unknown>>; tiles: unknown[] }
      expect(frame.items.every((i) => !('agentIds' in i))).toBe(true)
      expect(frame.tiles).toHaveLength(24)
    } finally { await plain.session.stop() }
  })

  it('drops member names before ids when the frame is over the firmware\'s token budget', async () => {
    const tabs = [0, 1].map((t) => Array.from({ length: 24 }, (_, i) => `agent-${t}-${i}`))
    const describe = (id: string) => ({ name: `name of ${id}`, engine: 'claude', machine: 'A machine' })
    const { session, port } = await connect(makeHost({ listSwarms: () => swarmsOf(tabs), describe }))
    try {
      port.say(PRO_HELLO)
      await vi.waitFor(() => expect(ofType(port, 'swarms')).toHaveLength(1))
      const items = (ofType(port, 'swarms')[0] as { items: Array<Record<string, unknown>> }).items
      expect(items.map((i) => i.agentIds)).toEqual(tabs)
      expect(items.every((i) => i.members === undefined)).toBe(true)
    } finally { await session.stop() }
  })

  it('pro hello pushes again when a member\'s machine goes offline or an agent moves', async () => {
    let state: CableMachine['state'] = 'ready'
    let swarms = swarmsOf([['far', 'b'], ['c']])
    const { session, port } = await connect(makeHost({
      listSwarms: () => swarms,
      listMachines: async () => ({ machines: [LOCAL_ROW, { id: 'm2', name: 'Far', state, local: false }], source: 'backend' as const }),
      describe: (id) => id === 'far' ? { name: 'Stylist', engine: 'codex', machine: 'Far' } : undefined,
    }))
    try {
      port.say(PRO_HELLO)
      await vi.waitFor(() => expect(ofType(port, 'swarms')).toHaveLength(1))
      state = 'offline'
      await session.syncSwarms()
      const sent = ofType(port, 'swarms') as Array<{ items: Array<{ members: Array<{ online: boolean }> }> }>
      expect(sent).toHaveLength(2)
      expect([sent[0].items[0].members[0].online, sent[1].items[0].members[0].online]).toEqual([true, false])
      swarms = swarmsOf([['b', 'far'], ['c']])      // a reorder inside the tab: same counts, same shape
      await session.syncSwarms()
      expect(ofType(port, 'swarms')).toHaveLength(3)
    } finally { await session.stop() }
  })

  it('pro hello gets the library, 6 rows a page', async () => {
    const { session, port } = await connect(richHost())
    try {
      port.say(PRO_HELLO)
      await vi.waitFor(() => expect(port.types()).toContain('player.library'))
      expect(port.sent[0].features).toContain('player.library')
      const first = ofType(port, 'player.library')[0] as { rows: unknown[] }
      expect(first).toMatchObject({ total: 71, offset: 0, request: 0 })
      expect(first.rows).toHaveLength(6)
      port.say({ t: 'player.library.get', offset: 65, request: 3 })
      await vi.waitFor(() => expect(ofType(port, 'player.library').at(-1)).toMatchObject({ offset: 65, request: 3 }))
      const page = ofType(port, 'player.library').at(-1)!
      expect((page.rows as Array<{ id: string }>).map((r) => r.id)).toEqual(library.slice(65).map((r) => r.id))
      expect(ofType(port, 'agent')).not.toContainEqual(expect.objectContaining({ id: 'session-70' }))
      expect(Math.max(...port.frames.map((f) => f.length))).toBeLessThan(CABLE_MAX_FRAME)
    } finally { await session.stop() }
  })

  it('library rows say working or question while this daemon has seen the turn live, the host status after', async () => {
    const { session, port } = await connect(richHost())
    const statusOf = (id: string) => ((ofType(port, 'player.library').at(-1)!.rows as Array<{ id: string; status: string }>)
      .find((r) => r.id === id))?.status
    try {
      port.say(PRO_HELLO)
      await vi.waitFor(() => expect(port.types()).toContain('player.library'))
      expect(statusOf('session-0')).toBe('paused')
      await session.turnStarted('session-0')
      await session.turnStep('session-1', 'Read · a.ts')
      await session.syncPlayerLibrary(true)
      expect([statusOf('session-0'), statusOf('session-1')]).toEqual(['working', 'working'])
      await session.question('session-0', 'q1', [{ key: 'k', q: 'Go?', options: ['Yes'] }])
      await session.syncPlayerLibrary(true)
      expect(statusOf('session-0')).toBe('question')
      await session.questionClose('session-0', 'q1')
      await session.syncPlayerLibrary(true)
      expect(statusOf('session-0')).toBe('working')        // answered: the turn goes on
      await session.summary('session-0', 'Sub done.', 'Sub done.', 'silent', undefined, true)
      await session.syncPlayerLibrary(true)
      expect(statusOf('session-0')).toBe('working')        // a sub-agent's end is not the turn's
      await session.turnDone('session-0')
      await session.turnError('session-1', 'boom')
      await session.syncPlayerLibrary(true)
      expect([statusOf('session-0'), statusOf('session-1')]).toEqual(['paused', 'paused'])
    } finally { await session.stop() }
  })

  it('a library sweep that says question or finished is state, not news: it sends the page and nothing else', async () => {
    // The session's own tick is held: its ping, a second after the start, would land among the frames counted below.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const rows = library.slice(0, 2).map((row, i) => ({ ...row, status: i === 0 ? 'question' as const : 'finished' as const }))
    const { session, port } = await connect(richHost({ playerLibrary: async () => rows }))
    try {
      port.say(PRO_HELLO)
      // The greeting is all in-memory sends: one turn drains it, through its last frame.
      await settle()
      expect(port.types()).toContain('player.library')
      expect(port.types().at(-1)).toBe('notif.replace')
      const before = port.sent.length
      await session.syncPlayerLibrary(true)
      await settle()
      expect(port.sent.slice(before).map((m) => m.t)).toEqual(['player.library'])
      expect((ofType(port, 'player.library').at(-1)!.rows as Array<{ status: string }>).map((r) => r.status))
        .toEqual(['question', 'finished'])
    } finally {
      vi.useRealTimers()
      await session.stop()
    }
  })

  it('ignores a malformed library request, and the capability resets with the port', async () => {
    const { session, port } = await connect(richHost())
    try {
      port.say(PRO_HELLO)
      await vi.waitFor(() => expect(port.types()).toContain('player.library'))
      const before = ofType(port, 'player.library').length
      for (const bad of [{ offset: -1, request: 1 }, { offset: 1_000_001, request: 1 }, { offset: 0, request: 4294967296 }, { offset: 1.5, request: 1 }, { offset: 0 }]) {
        port.say({ t: 'player.library.get', ...bad })
      }
      await settle()
      expect(ofType(port, 'player.library')).toHaveLength(before)
      await port.close('reconnect')
    } finally { await session.stop() }
    // A round dial on the next connection is not served the library, whatever the last one asked.
    const round = await connect(richHost())
    try {
      round.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(round.port.types()).toContain('notif.replace'))
      round.port.say({ t: 'player.library.get', offset: 0, request: 1 }); await settle()
      expect(round.port.types()).not.toContain('player.library')
    } finally { await round.session.stop() }
  })

  it('offers the library only when the host can list it', async () => {
    const { session, port } = await connect(makeHost())
    try {
      port.say(PRO_HELLO)
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      expect(port.sent[0].features).not.toContain('player.library')
      expect(port.types()).not.toContain('player.library')
    } finally { await session.stop() }
  })

  describe('a question the inbox refuses', () => {
    const text = `Approve  this\n\nplan? ${'Étape très longue. '.repeat(600)}`   // 12 kB: over the frame cap as it comes
    const plan = [{ key: 'plan', q: text, options: ['Approve', 'Keep planning'] }]
    let summary = ''
    for (const ch of text.split(/[ \t-\r]+/).filter(Boolean).join(' ')) {
      if (Buffer.byteLength(summary + ch, 'utf8') > 239) break
      summary += ch
    }
    summary = summary.trimEnd()
    const who = { name: 'Fix login screen', machine: '' }
    const ring = { t: 'question', agentId: 'a1', ...who, id: 'q1', questions: [{ key: '', q: summary, options: [] }] }

    it('reaches the dial as its small entry, rings once, is read as its summary and stays on the drawer until closed', async () => {
      const { session, port } = await connect(richHost())
      try {
        port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        port.sent.length = 0
        await session.question('a1', 'q1', plan)
        await session.question('a1', 'q1', plan)   // the core asks again as the devices reconnect: nothing
        expect(port.sent).toEqual([ring])
        expect(Buffer.byteLength(JSON.stringify(ring), 'utf8')).toBeLessThan(600)
        port.sent.length = 0
        await session.replaceNotifications([])
        expect(port.sent).toEqual([{ t: 'notif.replace', items: [{ agentId: 'a1', name: who.name, machine: '', summary, question: true }] }])
        port.say({ t: 'question.read', agentId: 'a1', requestId: 'read-1' })
        await vi.waitFor(() => expect(port.types()).toContain('question.state'))
        const state = ofType(port, 'question.state')[0]
        expect(state).toMatchObject({ ok: true, agentId: 'a1', id: 'q1', requestId: 'read-1', submitted: false,
          questions: [{ key: '', q: summary, options: [] }] })
        port.say({ t: 'answer.reviewed', agentId: 'a1', requestId: 'send-1', token: state.token, choices: [1] })
        await vi.waitFor(() => expect(port.types()).toContain('answer.receipt'))
        expect(ofType(port, 'answer.receipt')[0]).toMatchObject({ ok: false })
        port.sent.length = 0
        await session.questionClose('a1', 'q1')
        await session.replaceNotifications([])
        expect(port.sent).toEqual([{ t: 'question.close', agentId: 'a1', id: 'q1' }, { t: 'notif.replace', items: [] }])
      } finally { await session.stop() }
    })

    it('reaches a Pro in the same words each time', async () => {
      const { session, port } = await connect(richHost())
      try {
        port.say({ ...PRO_HELLO })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        port.sent.length = 0
        await session.question('a1', 'q1', plan)
        expect(port.sent).toEqual([ring])
        await session.turnDone('a1')
        await session.replaceNotifications([])   // its row leaves the dial
        port.sent.length = 0
        await session.question('a1', 'q1', plan)
        expect(port.sent).toEqual([ring])        // the Pro's mute is a hash of the id and these words
      } finally { await session.stop() }
    })

    it('with no agent or no id is not kept and not sent', async () => {
      const { session, port } = await connect(richHost())
      const ask = [{ key: 'k', q: 'Ship it?', options: ['yes', 'no'] }]
      try {
        port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0' })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        port.sent.length = 0
        await session.question('', 'q1', ask)
        await session.question('a1', '', ask)
        await session.question('a1', '', plan)
        await session.replaceNotifications([])
        expect(port.sent).toEqual([{ t: 'notif.replace', items: [] }])
      } finally { await session.stop() }
    })
  })

  describe('link counters in the dial log', () => {
    const linkLines = (log: DialLog) => readFileSync(log.currentPath, 'utf8').split('\n').filter((l) => l.includes('[daemon] link'))

    it('logs bytes and frames both ways at close, and the size of the printable text of non-frame bytes, never its words', async () => {
      const log = tmpLog()
      const { session, port } = await connect(makeHost(), log)
      try {
        port.say({ t: 'hello', product: 'harness', fw: '0.1.0', proto: 1, mac: 'aa:bb' })
        await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
        port.raw(Buffer.concat([Buffer.from('Guru Meditation Error: Core 0 panic\x00\x01ab\x02'), Buffer.from([0xa5])]))
        port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })   // a frame after the noise still decodes
        await settle()
        await port.close('unplugged')
        await log.flush()
      } finally { await session.stop() }
      const [line] = linkLines(log)
      const sentBytes = port.frames.reduce((n, f) => n + f.length, 0)
      expect(line).toContain('link at close')
      expect(line).toContain(`tx ${sentBytes} B in ${port.frames.length} frames`)
      expect(line).toMatch(/rx \d+ B in 2 frames/)
      expect(line).toMatch(/discarded \d+ B/)
      // A two-character run ('ab') is not text worth counting.
      expect(line).toContain('non-frame text 35 chars')
      expect(line).not.toContain('Guru')
    })

    it('never says the words of a frame of the dial\'s that arrived broken, which can be the person\'s', async () => {
      const log = tmpLog()
      const { session, port } = await connect(makeHost(), log)
      try {
        port.say({ t: 'hello', product: 'harness', fw: '0.1.0', proto: 1, mac: 'aa:bb' })
        await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
        // A turn the dial sends, its last byte lost on the cable: the decoder steps over its bytes as noise.
        const sent = encodeCableFrame(CableType.Json, Buffer.from(JSON.stringify({ t: 'turn.send', agentId: 'a1', text: 'SECRET-TEXT-MARKER' }), 'utf8'))
        port.raw(Buffer.from(sent.subarray(0, sent.length - 1)))
        port.raw(Buffer.from([sent[sent.length - 1] ^ 0xff]))
        await settle()
        await port.close('unplugged')
        await log.flush()
      } finally { await session.stop() }
      const [line] = linkLines(log)
      expect(line).toMatch(/corrupt 1 · discarded \d+ B · non-frame text \d+ chars/)
      expect(line).not.toContain('SECRET')
    })

    // #5469: the device's own plain lines (a boot loop's, a panic's) go into its log, redacted and bounded; a broken
    // frame's words never do.
    const plainLines = (log: DialLog) => readFileSync(log.currentPath, 'utf8').split('\n').filter((l) => l.includes('[daemon] |') || l.includes('plain text from the dial'))

    it('writes the device\'s own plain lines into its log at close, and no word of a broken frame', async () => {
      const log = tmpLog()
      const logged = vi.fn()
      const { session, port } = await connect(makeHost({ log: logged }), log)
      try {
        port.say({ t: 'hello', product: 'harness', fw: '0.1.0', proto: 1, mac: 'aa:bb' })
        await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
        port.raw(Buffer.from('rst:0xc (SW_CPU_RESET),boot:0x30f\r\n\x1b[0;32mI (2510) boot: reset reason: software\x1b[0m\r\n'))
        port.raw(Buffer.from("Guru Meditation Error: Core  0 panic'ed (Load access fault) at /home/dev/build/x.c\r\n"))
        const sent = encodeCableFrame(CableType.Json, Buffer.from(JSON.stringify({ t: 'turn.send', agentId: 'a1', text: 'SECRET-TEXT-MARKER' }), 'utf8'))
        port.raw(Buffer.from(sent.subarray(0, sent.length - 1)))
        port.raw(Buffer.from([sent[sent.length - 1] ^ 0xff, 0x0a]))
        await settle()
        await port.close('unplugged')
        await log.flush()
      } finally { await session.stop() }
      const lines = plainLines(log)
      expect(lines[0]).toMatch(/\[daemon\] plain text from the dial, last 3 lines:$/)
      expect(lines.slice(1).map((l) => l.replace(/^.*\[daemon\] \| /, ''))).toEqual([
        'rst:0xc (SW_CPU_RESET),boot:0x30f',
        'I (2510) boot: reset reason: software',
        "Guru Meditation Error: Core  0 panic'ed (Load access fault) at <path>",
      ])
      const all = readFileSync(log.currentPath, 'utf8')
      expect(all).not.toContain('SECRET')
      expect(all).not.toContain('/home/dev')
      expect(all.split('\n').find((l) => l.includes('link at close'))).toContain(' · plain lines 3')
      // The dial's log alone: the devices process's log has the link line, not the device's text.
      expect(JSON.stringify(logged.mock.calls)).toContain('link at close')
      expect(JSON.stringify(logged.mock.calls)).not.toContain('Guru Meditation')
    })

    it('writes the plain lines of a dial that greeted, then came back sending only a boot loop\'s text, as it lets it go', async () => {
      const log = tmpLog()
      const ports: LoopbackPort[] = []
      const session = new CableSession(makeHost(), log, async (onData, onClosed) => {
        const next = new LoopbackPort(onData, onClosed)
        ports.push(next)
        return next
      })
      try {
        session.start()
        await vi.waitFor(() => expect(ports).toHaveLength(1))
        ports[0].say({ t: 'hello', product: 'harness', fw: '0.1.0', proto: 1, mac: 'aa:bb' })
        await vi.waitFor(() => expect(ports[0].types()).toContain('agents.end'))
        await ports[0].close('unplugged')
        await vi.waitFor(() => expect(ports).toHaveLength(2), NEXT_TICKS)
        vi.useFakeTimers({ toFake: ['Date'] })
        ports[1].raw(Buffer.from('ESP-ROM:esp32p4-eco2-20240710\r\nE (2440) cable: owner dev@example.com token ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123\r\n'))
        await settle()
        vi.setSystemTime(Date.now() + 13_000)
        await vi.waitFor(async () => {
          await log.flush()
          expect(readFileSync(log.currentPath, 'utf8')).toContain('is not a Harness dial')
        }, NEXT_TICKS)
      } finally { vi.useRealTimers(); await session.stop() }
      await log.flush()
      const lines = plainLines(log)
      expect(lines.map((l) => l.replace(/^.*\[daemon\] (\| )?/, ''))).toEqual([
        'plain text from the dial, last 2 lines:',
        'ESP-ROM:esp32p4-eco2-20240710',
        'E (2440) cable: owner <email> token <token>',
      ])
    })

    it('writes the boot loop\'s lines from a new session for a dial that greeted in an earlier one, as the fleet makes one each time', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'cable-'))
      const first = await connect(makeHost(), new DialLog(dir))
      try {
        first.port.say({ t: 'hello', product: 'harness', fw: '0.1.0', proto: 1, mac: 'aa:bb' })
        await vi.waitFor(() => expect(first.port.types()).toContain('agents.end'))
      } finally { await first.session.stop() }
      vi.useFakeTimers({ toFake: ['Date'] })
      const log = new DialLog(dir)
      const { session, port } = await connect(makeHost(), log)
      try {
        port.raw(Buffer.from('Guru Meditation Error: Core  0 panic\'ed (Load access fault)\r\n'))
        await settle()
        vi.setSystemTime(Date.now() + 13_000)
        await vi.waitFor(async () => {
          await log.flush()
          expect(readFileSync(log.currentPath, 'utf8')).toContain('is not a Harness dial')
        }, NEXT_TICKS)
      } finally { vi.useRealTimers(); await session.stop() }
      await log.flush()
      expect(plainLines(log).map((l) => l.replace(/^.*\[daemon\] (\| )?/, ''))).toEqual([
        'plain text from the dial, last 1 lines:',
        "Guru Meditation Error: Core  0 panic'ed (Load access fault)",
      ])
    })

    it('keeps no plain lines of a port that never greeted, only the start of what it sent, and none of it reaches the process log', async () => {
      const log = tmpLog()
      const logged = vi.fn()
      const text = 'I (1) other: another product\'s line\r\n'
      await letGo(log, Buffer.from(text), makeHost({ log: logged }))
      expect(plainLines(log)).toEqual([])
      expect(readFileSync(log.currentPath, 'utf8').split('\n').filter((l) => l.includes('another product')))
        .toEqual([expect.stringMatching(/\[daemon\] start of what it sent/)])
      expect(logged).toHaveBeenCalled()
      expect(JSON.stringify(logged.mock.calls)).not.toContain('another product')
    })

    // #5905: a board that sends only text, a boot loop or a panic, says why in its log, even when it never greeted here.
    const headLines = (log: DialLog) => readFileSync(log.currentPath, 'utf8').split('\n')
      .filter((l) => l.includes('[daemon] start of what it sent')).map((l) => l.replace(/^.*?\[daemon\] /, ''))
    /** A session on [log] whose port sends [bytes] and no frame, until it lets the port go as no dial. */
    async function letGo(log: DialLog, bytes: Buffer, host = makeHost()): Promise<void> {
      const releases = () => readFileSync(log.currentPath, 'utf8').split('is not a Harness dial').length
      await log.flush()
      const before = existsSync(log.currentPath) ? releases() : 1
      vi.useFakeTimers({ toFake: ['Date'] })
      const { session, port } = await connect(host, log)
      try {
        port.raw(bytes)
        await settle()
        vi.setSystemTime(Date.now() + 13_000)
        await vi.waitFor(async () => {
          await log.flush()
          expect(releases()).toBeGreaterThan(before)
        }, NEXT_TICKS)
      } finally { vi.useRealTimers(); await session.stop() }
      await log.flush()
    }

    it('writes the first 256 B a port that is no dial sent, escaped, as it lets it go', async () => {
      const log = tmpLog()
      const logged = vi.fn()
      const boot = 'ESP-ROM:esp32s3-20210327\r\nBuild:Mar 27 2021\r\nrst:0xc (RTC_SW_CPU_RST),boot:0x8 (SPI_FAST_FLASH_BOOT)\r\nE (5) x: a\\b\x00\x01'
      const sent = Buffer.concat([Buffer.from(boot, 'latin1'), Buffer.from('z'.repeat(300))])
      await letGo(log, sent, makeHost({ log: logged }))
      const shown = 'ESP-ROM:esp32s3-20210327\\r\\nBuild:Mar 27 2021\\r\\nrst:0xc (RTC_SW_CPU_RST),boot:0x8 (SPI_FAST_FLASH_BOOT)\\r\\nE (5) x: a\\\\b\\x00\\x01'
      // Cut at 256 B, the word under way with it.
      expect(headLines(log)).toEqual([`start of what it sent (256 of ${sent.length} B): ${shown}<cut>`])
      // The dial's log alone, as its plain lines are.
      expect(JSON.stringify(logged.mock.calls)).not.toContain('ESP-ROM')
    })

    it('writes the start of what a port sent once, however often the fleet tries it again', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'cable-'))
      await letGo(new DialLog(dir), Buffer.from('rst:0x7 (TG0WDT_SYS_RST)\r\n'))
      const log = new DialLog(dir)
      await letGo(log, Buffer.from('rst:0x7 (TG0WDT_SYS_RST)\r\n'))
      expect(readFileSync(log.currentPath, 'utf8').split('is not a Harness dial')).toHaveLength(3)
      expect(headLines(log)).toEqual(['start of what it sent (26 of 26 B): rst:0x7 (TG0WDT_SYS_RST)\\r\\n'])
    })

    it('writes the start of what a port sent redacted, and a frame\'s text, where a person\'s words can be, not at all', async () => {
      const log = tmpLog()
      const frame = '{"t":"turn.send","text":"SECRET words"}'
      const sent = `E (2440) boot: see https://x.example/a by dev@example.com at /home/dev/fw.c\r\n${frame}\r\nI (2441) boot: ok`
      await letGo(log, Buffer.from(sent))
      expect(headLines(log)).toEqual([
        `start of what it sent (${sent.length} of ${sent.length} B): E (2440) boot: see <url> by <email> at <path>\\r\\n<text>\\r\\nI (2441) boot: ok`,
      ])
      expect(readFileSync(log.currentPath, 'utf8')).not.toContain('SECRET')
    })

    it('logs once a minute while connected, with the size of the text', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      const log = tmpLog()
      const { session, port } = await connect(makeHost(), log)
      try {
        port.say({ t: 'hello', product: 'harness', fw: '0.1.0', proto: 1, mac: 'aa:bb' })
        await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
        port.raw(Buffer.from('x'.repeat(500) + '\n'))
        vi.setSystemTime(Date.now() + 61_000)
        await vi.waitFor(async () => { await log.flush(); expect(linkLines(log).length).toBeGreaterThan(0) }, NEXT_TICKS)
      } finally { vi.useRealTimers(); await session.stop() }
      const [line] = linkLines(log)
      expect(line).toMatch(/\] link · tx \d+ B in \d+ frames · rx \d+ B in 1 frames/)
      // The last few bytes may still wait in the decoder for a header: what it stepped over is counted.
      expect(line).toMatch(/ · discarded (\d+) B · non-frame text \1 chars$/)
      expect(line).not.toContain('xxxx')
    })
  })

  // #5191: the Mac's write count beside the dial's own `alive` line, to read against the Pro's isr_rx/link_rx then.
  describe('tx at the dial\'s alive line', () => {
    const ALIVE = 'I (60000) ui: alive up=60s heap=100/200 lv=1 touches=3 last_press=12s'
    const txLines = (log: DialLog) => readFileSync(log.currentPath, 'utf8').split('\n').filter((l) => l.includes('[daemon] tx at alive'))
    const bytes = (frames: Uint8Array[]) => frames.reduce((n, f) => n + f.length, 0)

    it('writes the tx bytes and frames, and the bursts of writes with the largest, right after the alive line', async () => {
      stillClock()
      const log = tmpLog()
      const { session, port } = await connect(makeHost(), log)
      try {
        port.say({ t: 'hello', product: 'harness', fw: '0.1.0', proto: 1, mac: 'aa:bb' })
        // Not vi.waitFor: under a fake Date it moves the clock as it polls, and would split the greeting's burst.
        for (let i = 0; i < 50 && !port.types().includes('agents.end'); i++) await settle()
        expect(port.types()).toContain('agents.end')
        await settle()
        const first = bytes(port.frames)                // the greeting's answer: one burst, the clock never moved
        vi.setSystemTime(Date.now() + 1_000)
        await session.replaceNotifications([])
        await session.replaceNotifications([])
        const second = bytes(port.frames) - first
        vi.setSystemTime(Date.now() + 1_000)
        await session.replaceNotifications([])
        const third = bytes(port.frames) - first - second
        expect(second).toBeGreaterThan(0)
        expect(third).toBeGreaterThan(0)
        port.logLine(ALIVE)
        // Read at the line, before the flush: a tick's ping during it would be written after the line.
        const tx = bytes(port.frames)
        const frames = port.frames.length
        await log.flush()
        const lines = readFileSync(log.currentPath, 'utf8').split('\n')
        const at = lines.findIndex((l) => l.includes('alive up=60s'))
        expect(lines[at + 1]).toMatch(new RegExp(`\\[daemon\\] tx at alive · ${tx} B in ${frames} frames · 3 bursts, largest ${Math.max(first, second, third)} B$`))
      } finally { await session.stop() }
    })

    it('counts writes back to back as one burst, however long each takes to go out', async () => {
      stillClock()
      const log = tmpLog()
      const { session, port } = await connect(makeHost(), log)
      try {
        port.say({ t: 'hello', product: 'harness', fw: '0.1.0', proto: 1, mac: 'aa:bb' })
        for (let i = 0; i < 50 && !port.types().includes('agents.end'); i++) await settle()
        expect(port.types()).toContain('agents.end')
        await settle()
        // A dial slow to take bytes: each write takes longer than the burst gap, and the next is asked for as it ends.
        const write = port.write.bind(port)
        port.write = async (bytes) => { await write(bytes); vi.setSystemTime(Date.now() + 30) }
        vi.setSystemTime(Date.now() + 1_000)
        const before = port.frames.length
        await session.replaceNotifications([])
        await session.replaceNotifications([])
        expect(port.frames.length - before).toBeGreaterThanOrEqual(2)
        port.logLine(ALIVE)
        await log.flush()
      } finally { await session.stop() }
      // The greeting's answer, then the notices one after another with no time between them on the wire.
      expect(txLines(log)).toEqual([expect.stringMatching(/ · 2 bursts, largest \d+ B$/)])
    })

    it('writes the line in the dial\'s log alone, where the alive line it is read against is', async () => {
      stillClock()
      const said: string[] = []
      const log = tmpLog()
      const { session, port } = await connect(makeHost({ log: (line) => { said.push(line) } }), log)
      try {
        port.say({ t: 'hello', product: 'harness', fw: '0.1.0', proto: 1, mac: 'aa:bb' })
        await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
        port.logLine(ALIVE)
        await log.flush()
      } finally { await session.stop() }
      expect(txLines(log)).toHaveLength(1)
      expect(said.filter((line) => line.includes('tx at alive'))).toEqual([])
    })

    it('writes one line however many alive lines come within 50 seconds, and the next one at 50', async () => {
      stillClock()
      const log = tmpLog()
      const { session, port } = await connect(makeHost(), log)
      try {
        port.say({ t: 'hello', product: 'harness', fw: '0.1.0', proto: 1, mac: 'aa:bb' })
        await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
        const from = Date.now()
        for (let i = 0; i < 10; i++) {
          port.logLine(ALIVE)
          vi.setSystemTime(Date.now() + 4_000)
        }
        await log.flush()
        expect(txLines(log)).toHaveLength(1)
        vi.setSystemTime(from + 50_000)
        port.logLine(ALIVE)
        await log.flush()
      } finally { await session.stop() }
      expect(txLines(log)).toHaveLength(2)
    })

    it('stays under 160 characters with large counters, so a day of them is far below the log\'s cap', async () => {
      stillClock()
      const log = tmpLog()
      const { session, port } = await connect(makeHost(), log)
      const big = 9_999_999_999
      try {
        port.say({ t: 'hello', product: 'harness', fw: '0.1.0', proto: 1, mac: 'aa:bb' })
        await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
        // Counters past what a long day reaches, set where the session keeps them.
        const traffic = (session as unknown as { traffic: Record<string, number> }).traffic
        Object.assign(traffic, { tx: big, txFrames: big, bursts: big, largest: big })
        port.logLine(ALIVE)
        await log.flush()
      } finally { await session.stop() }
      const [line] = txLines(log)
      expect(line).toContain(`tx at alive · ${big} B in ${big} frames · ${big} bursts, largest ${big} B`)
      expect(line.length).toBeLessThan(160)
    })
  })
})

// A notice card stays open through its agent's turn start (docs/plans/2026-11-27-dial-notice-cards-agent-closes-design.md,
// rule 9). Pro firmware before 0.1.19 drops the agent's question there, so the Pro gets the card back held; the round
// dial keeps it, and any question frame rings it.
describe("a notice card after its agent's turn start", () => {
  const LINE = 'Ship the release?'
  const notice = [{ key: 'notice', q: LINE, options: ['In Terminal'] }]
  const CARD = `${SHOWN_ONLY_PREFIX}1b2c3d4e-0000-4000-8000-000000000001`
  // As each firmware greets today: both say questionTier.
  const PRO = { t: 'hello', product: 'harness', mac: 'aa:bb', board: 'pro', questionTier: 'v1' }
  const ROUND = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0', questionTier: 'v1' }
  const ofType = (port: LoopbackPort, t: string) => port.sent.filter((m) => m.t === t)
  const after = (port: LoopbackPort, t: string) => port.sent.slice(port.types().indexOf(t) + 1)

  /** A dial that greeted and was rung a1's question `id`, the window's drawer naming a1's question as its row. */
  async function rung(hello: Record<string, unknown>, id: string, questions: unknown = notice) {
    const { session, port } = await connect(makeHost({
      listUnread: () => [{ agentId: 'a1', machineId: 'mac-local', question: true, text: LINE }] }))
    port.say(hello)
    await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
    await session.question('a1', id, questions)
    await vi.waitFor(() => expect(ofType(port, 'question')).toMatchObject([{ agentId: 'a1', id }]))
    await settle()
    port.sent.length = 0
    return { session, port }
  }

  it('a Pro gets the card back as a drawer row after the turn starts', async () => {
    const { session, port } = await rung(PRO, CARD)
    try {
      await session.turnStarted('a1')
      expect(after(port, 'turn.started').filter((m) => m.t === 'notif.replace')).toEqual([{ t: 'notif.replace',
        items: [expect.objectContaining({ agentId: 'a1', summary: LINE, question: true })] }])
      expect(ofType(port, 'question')).toEqual([])
    } finally { await session.stop() }
  })

  it('a Pro gets the row once a card, not at every turn start', async () => {
    const { session, port } = await rung(PRO, CARD)
    const next = `${SHOWN_ONLY_PREFIX}5f6a7b8c-0000-4000-8000-000000000002`
    try {
      // A turn starts again at each of its working cards.
      await session.turnStarted('a1')
      await session.turnStarted('a1')
      expect(ofType(port, 'notif.replace')).toHaveLength(1)
      await session.question('a1', next, notice)
      expect(ofType(port, 'question')).toMatchObject([{ agentId: 'a1', id: next }])
      port.sent.length = 0
      await session.turnStarted('a1')
      expect(ofType(port, 'notif.replace')).toHaveLength(1)
      expect(ofType(port, 'question')).toEqual([])
    } finally { await session.stop() }
  })

  it('the round dial gets no question frame after a turn start', async () => {
    const { session, port } = await rung(ROUND, CARD)
    try {
      await session.turnStarted('a1')
      await session.turnStarted('a1')
      expect(ofType(port, 'turn.started')).toHaveLength(2)
      expect(ofType(port, 'question')).toEqual([])
      expect(ofType(port, 'notif.replace')).toEqual([])
    } finally { await session.stop() }
  })

  // The firmware drops it at any state but asking (pod_model.c set_state): a turn's end and a live summary as well.
  it.each<[string, string, (session: Awaited<ReturnType<typeof rung>>['session']) => Promise<void>]>([
    ['its turn ends', 'turn.done', (session) => session.turnDone('a1')],
    ['its turn fails', 'turn.error', (session) => session.turnError('a1', 'Build failed')],
    ['its recap comes', 'summary', (session) => session.summary('a1', 'Shipped it.', 'Shipped it.', 'silent')],
  ])('a Pro gets the card back as a drawer row after %s; the round dial gets nothing', async (_, t, end) => {
    const pro = await rung(PRO, CARD)
    try {
      await end(pro.session)
      expect(after(pro.port, t).filter((m) => m.t === 'notif.replace')).toEqual([{ t: 'notif.replace',
        items: [expect.objectContaining({ agentId: 'a1', summary: LINE, question: true })] }])
      expect(ofType(pro.port, 'question')).toEqual([])
    } finally { await pro.session.stop() }
    const round = await rung(ROUND, CARD)
    try {
      await end(round.session)
      expect(ofType(round.port, t)).toHaveLength(1)
      expect(ofType(round.port, 'question')).toEqual([])
      expect(ofType(round.port, 'notif.replace')).toEqual([])
    } finally { await round.session.stop() }
  })

  // A prompt an outside agent waits on is shown only too, under the same prefix, and goes with its wait: held, its row
  // would stay on the Pro after the agent moved on.
  it("a Pro is not given back an outside agent's waiting prompt", async () => {
    const { session, port } = await rung(PRO, CARD, [{ key: 'prompt', q: LINE, options: ['In Orca'] }])
    try {
      await session.turnStarted('a1')
      await session.turnDone('a1')
      expect(ofType(port, 'notif.replace')).toEqual([])
      expect(ofType(port, 'question')).toEqual([])
    } finally { await session.stop() }
  })

  it("a Pro is not given back an agent's real question", async () => {
    const { session, port } = await rung(PRO, 'q1', [{ key: 'k', q: LINE, options: ['yes', 'no'] }])
    try {
      await session.turnStarted('a1')
      expect(ofType(port, 'turn.started')).toHaveLength(1)
      expect(ofType(port, 'notif.replace')).toEqual([])
      expect(ofType(port, 'question')).toEqual([])
    } finally { await session.stop() }
  })
})

// The round dial was told a failed turn once, as turn.error: one that failed while it was unplugged, or before it booted,
// never showed on it. The drawer each attach sends carries it now, as the round's firmware reads `failed` on a row.
describe('a failed turn in the drawer an attach sends', () => {
  const ROUND = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0', questionTier: 'v1' }
  const POD = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.16', ...PRO }
  const FAILED = [{ agentId: 'a1', text: 'Build failed' }]
  const failedRow = { agentId: 'a1', name: 'Fix login screen', machine: '', summary: 'Build failed', question: false, failed: true }
  const news = (agentId: string, text: string): UnreadNotification => ({ agentId, machineId: 'mac-local', question: false, text })
  const drawers = (port: LoopbackPort) => port.sent.filter((m) => m.t === 'notif.replace')
  /** The frames that ring or wake the round dial. */
  const rings = (port: LoopbackPort) => port.sent.filter((m) => ['turn.error', 'summary', 'question'].includes(m.t as string))
  const settled = async () => { for (let i = 0; i < 12; i++) await settle() }

  async function attached(hello: Record<string, unknown>, over: Partial<CableHost> = {}) {
    const { session, port } = await connect(makeHost({ failedRows: () => FAILED, ...over }))
    port.say(hello)
    await settled()
    return { session, port }
  }

  it('gives the round dial a row of its own for an agent with no news row', async () => {
    const { session, port } = await attached(ROUND)
    try {
      expect(drawers(port)).toEqual([{ t: 'notif.replace', items: [failedRow] }])
    } finally { await session.stop() }
  })

  // An outside agent's failure carries no words, and the round dial draws a news row of no summary as done.
  it("words the round dial's own row of a failure with no text as the round's empty turn.error", async () => {
    const { session, port } = await attached(ROUND, { failedRows: () => [{ agentId: 'a1', text: '' }] })
    try {
      expect(drawers(port)).toEqual([{ t: 'notif.replace', items: [{ ...failedRow, summary: 'The turn failed' }] }])
    } finally { await session.stop() }
  })

  it("marks the round dial's news row of that agent failed, in the window's words", async () => {
    const { session, port } = await attached(ROUND, { listUnread: () => [news('a1', 'The login build broke on CI.')] })
    try {
      expect(drawers(port)).toEqual([{ t: 'notif.replace', items: [{ ...failedRow, summary: 'The login build broke on CI.' }] }])
    } finally { await session.stop() }
  })

  it("puts the round dial's failed row after the questions, before the other news", async () => {
    const { session, port } = await attached(ROUND, { listUnread: () => [
      news('a3', 'Shipped the release notes today.'), { agentId: 'a2', machineId: 'mac-local', question: true, text: 'Ship it?' }] })
    try {
      expect((drawers(port)[0].items as Array<{ agentId: string }>).map((row) => row.agentId)).toEqual(['a2', 'a1', 'a3'])
    } finally { await session.stop() }
  })

  // A row of few words waits for its agent's history, a cloud round trip for another machine's: a turn that started or a
  // tap meanwhile ended the failure, and the drawer sent after it must not bring the failure back.
  it('leaves out a failure that ended while the drawer read its history', async () => {
    let finish!: (value: Array<{ recap: string; text: string }>) => void
    const history = new Promise<Array<{ recap: string; text: string }>>((resolve) => { finish = resolve })
    let held = false
    let failures = [{ agentId: 'a1', text: 'Build failed' }, { agentId: 'a2', text: 'Tests failed' }]
    const { session, port } = await attached(ROUND, { failedRows: () => failures, recentSummaries: async () => held ? history : [] })
    try {
      held = true
      const drawer = session.replaceNotifications([news('a1', 'done')])
      failures = []
      finish([{ recap: 'The login build broke on CI.', text: 'The login build broke on CI.' }])
      await drawer
      expect((drawers(port).at(-1)!.items as Array<Record<string, unknown>>).map((row) => [row.agentId, row.failed])).toEqual([['a1', undefined]])
    } finally { await session.stop() }
  })

  // A dial says what it is in its hello: a drawer sent before it, as a window's list changed while the dial booted, would
  // have given a Pro the failed rows too.
  it('gives a dial that has not said hello no failed row', async () => {
    const { session, port } = await connect(makeHost({ failedRows: () => FAILED, listUnread: () => [news('a3', 'Shipped the release notes today.')] }))
    try {
      await session.replaceNotifications()
      expect((drawers(port)[0].items as Array<Record<string, unknown>>).map((row) => [row.agentId, row.failed])).toEqual([['a3', undefined]])
    } finally { await session.stop() }
  })

  it('gives a Pro no failed field and no row of its own', async () => {
    const quiet = await attached(POD)
    try {
      expect(drawers(quiet.port)).toEqual([{ t: 'notif.replace', items: [] }])
    } finally { await quiet.session.stop() }
    const listed = await attached(POD, { listUnread: () => [news('a1', 'The login build broke on CI.')] })
    try {
      const { failed: _failed, ...row } = failedRow
      expect(drawers(listed.port)).toEqual([{ t: 'notif.replace', items: [{ ...row, summary: 'The login build broke on CI.' }] }])
    } finally { await listed.session.stop() }
  })

  // The drawer neither rings nor wakes the round dial (ui_notif_replace): a replug must not tell the failure as a new one.
  it('tells the round dial again at its replug in the drawer alone, with no ring', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const ports: LoopbackPort[] = []
    const session = new CableSession(makeHost({ failedRows: () => FAILED }), tmpLog(), async (onData, onClosed) => {
      const next = new LoopbackPort(onData, onClosed)
      ports.push(next)
      return next
    })
    session.start()
    try {
      await vi.advanceTimersByTimeAsync(0)
      ports[0].say(ROUND)
      await vi.advanceTimersByTimeAsync(0)
      await ports[0].close('unplugged')
      // The tick reopens a port 2 s after it last opened one.
      await vi.advanceTimersByTimeAsync(2_000)
      expect(ports).toHaveLength(2)
      ports[1].say(ROUND)
      await vi.advanceTimersByTimeAsync(0)
      for (const port of ports) {
        expect(drawers(port)).toEqual([{ t: 'notif.replace', items: [failedRow] }])
        expect(rings(port)).toEqual([])
      }
    } finally { await session.stop() }
  })
})

// A quiet prompt of Clarify's turn takes the one place its agent has on a dial (Diego, 2026-12-01): an older round dial may
// have the card behind it open, and that card's own close is dropped from then on.
describe("a held question that takes another's place", () => {
  const ROUND = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '1.0.0', questionTier: 'v1' }
  const BEFORE_TIER = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.0' }
  const POD = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.16', ...PRO, questionTier: 'v1' }
  const NEEDS = { ...ROUND, needs: 'v1' }
  const CARD = `${SHOWN_ONLY_PREFIX}b`
  const WAIT = `${SHOWN_ONLY_PREFIX}w`
  const notice = (q: string) => [{ key: 'notice', q, options: ['In Orca'] }]
  const prompt = [{ key: 'prompt', q: 'Run the tests?', options: ['In Orca'] }]
  const pane = [{ key: 'scope', q: 'Which scope?', options: ['All', 'This file'] }]
  const closing = (id: string) => ({ t: 'question.close', agentId: 'a1', id })
  const row = (text: string): UnreadNotification[] => [{ agentId: 'a1', machineId: 'mac-local', question: true, text }]
  const drawn = (text: string) => ({ t: 'notif.replace', items: [expect.objectContaining({ agentId: 'a1', summary: text, question: true })] })
  const ofType = (port: LoopbackPort, t: string) => port.sent.filter((m) => m.t === t)
  /** The frames, without a Pro's count of them. */
  const frames = (port: LoopbackPort) => port.sent.map(({ seq: _seq, ...frame }) => frame)
  const questions = (port: LoopbackPort) => frames(port).filter(({ t }) => t === 'question' || t === 'question.close')
  const clear = (port: LoopbackPort) => { port.sent.length = 0 }

  async function greeted(hello: Record<string, unknown>, over: Partial<CableHost> = {}) {
    const { session, port } = await connect(makeHost({ needRows: () => [], ...over }))
    onTestFinished(() => session.stop())
    port.say(hello)
    await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
    await settle()
    clear(port)
    return { session, port }
  }

  /** Its row opens to that question; what the dial heard is forgotten. */
  async function opens(port: LoopbackPort, id: string) {
    clear(port)
    port.say({ t: 'question.read', agentId: 'a1', requestId: 'read-1' })
    await vi.waitFor(() => expect(ofType(port, 'question.state')).toMatchObject([{ ok: true, id }]))
    clear(port)
  }

  /** The card held and drawn, as one that came up behind another is, and its screen open. */
  async function reading(hello: Record<string, unknown>) {
    const dial = await greeted(hello)
    await dial.session.hold('a1', CARD, notice('Merge it?'))
    await dial.session.replaceNotifications(row('Merge it?'))
    await opens(dial.port, CARD)
    return dial
  }

  const OLD: Array<[string, Record<string, unknown>]> = [
    ['a round dial', ROUND], ['a round dial from before questionTier', BEFORE_TIER], ['a Pro', POD],
  ]

  it.each(OLD)('closes the one %s shows, once, before its own row', async (_, hello) => {
    const { session, port } = await reading(hello)
    await session.hold('a1', WAIT, prompt)
    await session.replaceNotifications(row('Run the tests?'))
    expect(frames(port)).toEqual([closing(CARD), drawn('Run the tests?')])
    await opens(port, WAIT)
  })

  it.each(OLD)('closes the one that rang on %s', async (_, hello) => {
    const { session, port } = await greeted(hello)
    await session.question('a1', CARD, notice('Merge it?'))
    expect(ofType(port, 'question')).toMatchObject([{ id: CARD }])
    clear(port)
    await session.hold('a1', WAIT, prompt)
    expect(frames(port)).toEqual([closing(CARD)])
  })

  // The close of the one behind comes while the prompt is the open one, and is dropped.
  it.each(OLD)('%s is left on no screen of one that went behind it', async (_, hello) => {
    const { session, port } = await reading(hello)
    await session.hold('a1', WAIT, prompt)
    await session.replaceNotifications(row('Run the tests?'))
    await session.questionClose('a1', CARD)
    await session.questionClose('a1', WAIT)
    await session.replaceNotifications([])
    expect(frames(port)).toEqual([closing(CARD), drawn('Run the tests?'), closing(WAIT), { t: 'notif.replace', items: [] }])
  })

  it.each(OLD)('one that is still open comes back by itself on %s, and opens', async (_, hello) => {
    const { session, port } = await reading(hello)
    await session.hold('a1', WAIT, prompt)
    await session.replaceNotifications(row('Run the tests?'))
    await session.questionClose('a1', WAIT)
    await session.hold('a1', CARD, notice('Merge it?'))
    await session.replaceNotifications(row('Merge it?'))
    expect(frames(port)).toEqual([closing(CARD), drawn('Run the tests?'), closing(WAIT), drawn('Merge it?')])
    await opens(port, CARD)
  })

  // Covered, the prompt closes and the card is back; uncovered, the prompt is held again under a new id.
  it.each(OLD)("closes it again on %s as a window's tab that covered the prompt goes", async (_, hello) => {
    const { session, port } = await reading(hello)
    await session.hold('a1', WAIT, prompt)
    await session.replaceNotifications(row('Run the tests?'))
    await session.questionClose('a1', WAIT)
    await session.hold('a1', CARD, notice('Merge it?'))
    await session.replaceNotifications(row('Merge it?'))
    clear(port)
    await session.hold('a1', `${SHOWN_ONLY_PREFIX}w2`, prompt)
    await session.replaceNotifications(row('Run the tests?'))
    expect(frames(port)).toEqual([closing(CARD), drawn('Run the tests?')])
  })

  // A question an agent queued while it works, whose next takes its place in the same turn (#5520): the first's frame
  // goes, as its own close never comes, and the next is read when its row is opened.
  it.each([...OLD, ['a dial that says needs', NEEDS] as [string, Record<string, unknown>]])('closes the queued question its next replaces on %s', async (_, hello) => {
    const { session, port } = await greeted(hello)
    await session.question('a1', 'qu_1', pane)
    expect(ofType(port, 'question')).toMatchObject([{ id: 'qu_1' }])
    clear(port)
    await session.hold('a1', 'qu_2', [{ key: 'ship', q: 'Ship it today?', options: ['Yes', 'No'] }], true)
    expect(frames(port)).toEqual([closing('qu_1')])
    await opens(port, 'qu_2')
  })

  describe('closes nothing', () => {
    it.each([...OLD, ['a dial that says needs', NEEDS] as [string, Record<string, unknown>]])('of the same id, on %s', async (_, hello) => {
      const { session, port } = await reading(hello)
      await session.hold('a1', CARD, notice('Merge it?'))
      await session.hold('a1', CARD, notice('Merge it? · 1 of 2'))
      expect(frames(port)).toEqual([])
    })

    it.each<[string, (session: CableSession) => Promise<void>]>([
      ['rang in it', (session) => session.question('a1', CARD, notice('Merge it?'))],
      ['is held', (session) => session.hold('a1', CARD, notice('Merge it?'))],
    ])('on a dial that says needs, whose list takes over, of one that %s', async (_, comes) => {
      const { session, port } = await greeted(NEEDS)
      await comes(session)
      await session.replaceNotifications([])
      clear(port)
      await session.hold('a1', WAIT, prompt)
      await session.replaceNotifications([])
      expect(frames(port)).toEqual([{ t: 'notif.replace', items: [] }])
    })

    it.each(OLD)('of one %s was never shown', async (_, hello) => {
      const { session, port } = await greeted(hello)
      await session.hold('a1', CARD, notice('Merge it?'))
      await session.hold('a1', WAIT, prompt)
      expect(frames(port)).toEqual([])
    })

    it('of one whose id a Pro cannot keep', async () => {
      const { session, port } = await greeted(POD)
      await session.hold('a1', `${SHOWN_ONLY_PREFIX}${'x'.repeat(64)}`, notice('Merge it?'))
      await session.replaceNotifications(row('Merge it?'))
      clear(port)
      await session.hold('a1', WAIT, prompt)
      expect(frames(port)).toEqual([])
    })

    it.each(OLD)('as %s comes back with neither in its RAM: the prompt is a row again', async (_, hello) => {
      const { session, port } = await reading(hello)
      await session.hold('a1', WAIT, prompt)
      await session.replaceNotifications(row('Run the tests?'))
      clear(port)
      port.say({ ...hello, fw: '1.0.1' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await settle()
      await session.hold('a1', WAIT, prompt)
      await session.replaceNotifications(row('Run the tests?'))
      expect(questions(port)).toEqual([])
      expect(frames(port).at(-1)).toEqual(drawn('Run the tests?'))
    })

    it.each(OLD)('of one %s was shown before it came back, not since', async (_, hello) => {
      const attach: { reads?: Promise<void> } = {}
      const { session, port } = await greeted(hello, { onDialAttached: () => attach.reads })
      await session.question('a1', CARD, notice('Merge it?'))
      clear(port)
      let land!: () => void
      attach.reads = new Promise<void>((resolve) => { land = resolve })
      port.say({ ...hello, fw: '1.0.1' })
      await settle()
      await session.hold('a1', WAIT, prompt)
      land()
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await settle()
      expect(ofType(port, 'question.close')).toEqual([])
    })
  })

  // What is held with Clarify off: each frame is the one that was sent before a held question closed another.
  describe('with no Clarify', () => {
    it.each(OLD)('%s is told of a card, its new place and the next one up as before', async (_, hello) => {
      const { session, port } = await greeted(hello)
      await session.hold('a1', CARD, notice('Merge it?'))
      await session.replaceNotifications(row('Merge it?'))
      await session.hold('a1', CARD, notice('Merge it? · 1 of 2'))
      await session.replaceNotifications(row('Merge it? · 1 of 2'))
      await session.questionClose('a1', CARD)
      await session.hold('a1', `${SHOWN_ONLY_PREFIX}c`, notice('Release it?'))
      await session.replaceNotifications(row('Release it?'))
      expect(frames(port)).toEqual([drawn('Merge it?'), drawn('Merge it? · 1 of 2'), closing(CARD), drawn('Release it?')])
    })

    it.each(OLD)('%s is told of a prompt that rings over a card, and of the card after it, as before', async (_, hello) => {
      const { session, port } = await reading(hello)
      await session.question('a1', WAIT, prompt)
      await session.questionClose('a1', WAIT)
      await session.hold('a1', CARD, notice('Merge it?'))
      await session.replaceNotifications(row('Merge it?'))
      expect(frames(port)).toMatchObject([{ t: 'question', id: WAIT }, closing(WAIT), { t: 'notif.replace' }])
    })

    // A Harness agent's next turn lets its card out over a question of its last one, which nobody closes.
    it.each(OLD)('%s hears no close of a question its agent left open, as before', async (_, hello) => {
      const { session, port } = await greeted(hello)
      await session.question('a1', 'req-1', pane)
      clear(port)
      await session.hold('a1', CARD, notice('Merge it?'))
      await session.replaceNotifications(row('Merge it?'))
      expect(frames(port)).toEqual([drawn('Merge it?')])
    })
  })
})

describe('the Needs you rows (docs/plans/2026-11-30-notice-reply-design.md, "The cable")', () => {
  // As each firmware greets. The round dial's next one says needs too.
  const ROUND = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.6', proto: 3, appFilter: 'v1', questionTier: 'v1' }
  const NEEDS = { ...ROUND, needs: 'v1' }
  const POD = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.16', proto: 3, ...PRO }
  const THREE: CableAgent[] = [...AGENTS, { id: 'h3', name: 'Pane agent', engine: 'claude' }]
  const CARD = `${SHOWN_ONLY_PREFIX}0a1b2c3d`
  const WAIT = `${SHOWN_ONLY_PREFIX}w2`
  const notice = [{ key: 'notice', q: 'Waiting · Merge it?', options: ['In Orca'] }]
  const prompt = [{ key: 'prompt', q: 'Run the tests? · answer in Ghostty', options: ['In Ghostty'] }]
  const pane = [{ key: 'scope', q: 'Which scope?', options: ['All', 'This file'] }]
  const unread = (agentId: string, text: string, question = true): UnreadNotification =>
    ({ agentId, machineId: 'mac-local', question, text })
  const needRow = (over: Partial<NeedRow> = {}): NeedRow => ({
    id: '0a1b2c3d', agentId: 'a1', engine: 'claude', text: 'Waiting · Merge it?', at: Date.now(), kind: 'card', act: '', where: 'Orca',
    newAt: performance.now(), takes: true, ...over,
  })
  const waitRow = () => needRow({ id: 'w0000001', agentId: 'a2', engine: 'codex', text: 'Run the tests?', kind: 'wait', where: 'Ghostty' })
  const paneRow = () => needRow({ id: 'q0000001', agentId: 'h3', text: 'Which scope?', kind: 'pane', where: 'Harness' })
  const ofType = (port: LoopbackPort, t: string) => port.sent.filter((m) => m.t === t)
  const only = (port: LoopbackPort, ...types: string[]) => port.types().filter((t) => types.includes(t))
  /** Each needs frame's rows by their ids, with `r` and `t` for a ring and a take. */
  const marks = (port: LoopbackPort) => ofType(port, 'needs').map((m) =>
    (m.items as Array<{ id: string; ring?: true; take?: true }>).map(({ id, ring, take }) => `${id}${ring ? ' r' : ''}${take ? ' t' : ''}`))
  const clear = (port: LoopbackPort) => { port.sent.length = 0 }
  // The session's clock stands still but for a tick, so everything a message sets off has gone after a few turns. Turns of
  // setImmediate, which no clock here holds: a desk's may hold the session's timeouts.
  const settled = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)) }
  const tick = async () => {
    vi.advanceTimersByTime(1_000)
    await settled()
  }

  /** What the devices hold: the rows, the drawer rows of the cards and the waits, and the window's news. [timeouts]: the
   *  session's timeouts are on the test's clock too. */
  function desk(over: Partial<CableHost> = {}, timeouts = false) {
    vi.useFakeTimers({
      toFake: ['Date', 'performance', 'setInterval', 'clearInterval', ...(timeouts ? ['setTimeout', 'clearTimeout'] as const : [])],
      now: 1_700_000_000_000,
    })
    onTestFinished(() => { vi.useRealTimers() })
    const state = { rows: [] as NeedRow[], asked: [] as UnreadNotification[], news: [] as UnreadNotification[] }
    const listUnread = vi.fn((opts?: { needs?: boolean }) => {
      const asked = opts?.needs ? [] : state.asked
      return [...asked, ...state.news.filter((row) => !asked.some(({ agentId }) => agentId === row.agentId))]
    })
    const needRows = vi.fn(() => state.rows)
    const host = makeHost({
      listAgents: async () => THREE, agentTotal: () => THREE.length, listUnread, needRows,
      describe: (id) => {
        const agent = THREE.find((a) => a.id === id)
        return agent && { name: agent.name, engine: agent.engine ?? '', machine: 'Mac' }
      },
      ...over,
    })
    return { host, state, listUnread, needRows }
  }

  async function greeted(host: CableHost, says: Record<string, unknown> = NEEDS, log?: DialLog) {
    const c = await connect(host, log)
    onTestFinished(() => c.session.stop())
    c.port.say(says)
    await settled()
    return c
  }

  /** A machine list under way in the push chain until it is released: what is queued after it waits. */
  function heldPush(session: CableSession, host: CableHost) {
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    host.listMachines = async () => {
      await held
      return { machines: [LOCAL_ROW], source: 'backend' }
    }
    const pushed = session.syncMachines(true)
    return { pushed, release }
  }

  describe('the capability', () => {
    const features = (port: LoopbackPort) => ofType(port, 'welcome')[0].features as string[]

    it.each<[string, Record<string, unknown>]>([
      ['absent', {}], ['true', { needs: true }], ['1', { needs: 1 }], ['v2', { needs: 'v2' }], ['empty', { needs: '' }],
    ])('%s is off: no rows go, and none are read', async (_, says) => {
      const { host, state, needRows, listUnread } = desk()
      state.rows = [needRow()]
      const { session, port } = await greeted(host, { ...ROUND, ...says })
      expect(features(port)).not.toContain('needs')
      expect(session.wantsNeeds).toBe(false)
      await session.syncNeeds(true)
      await tick()
      port.say({ t: 'agents.list' })
      await settled()
      expect(ofType(port, 'needs')).toEqual([])
      expect(needRows).not.toHaveBeenCalled()
      expect(listUnread.mock.calls).toEqual([[{ needs: false }], [{ needs: false }]])
    })

    const FULL: Partial<CableHost> = {
      form: async () => ({ ok: false, active: false, error: 'test' }),
      visit: async () => ({ ok: false, active: false, error: 'test' }),
      selectPassage: async () => ({ ok: false, error: 'test' }),
      answerReviewed: async () => ({ ok: false, error: 'test' }),
      needRows: () => [],
      needsIgnore: () => false,
      needsPick: () => false,
    }
    const NINE = ['voice.draft', 'agents.refresh', 'form', 'selection', 'visit', 'question.review', 'apps.switch', 'question.tier', 'settings']

    it('needsIgnore is a twelfth name, after needsText', async () => {
      const twelve = features((await greeted(appHost(FULL).host)).port)
      expect(twelve).toEqual([...NINE.slice(0, 8), 'needs', 'needsText', 'needsIgnore', 'settings'])
      // The dial drops every feature of a welcome that lists more than 16 names.
      expect(twelve.length).toBeLessThanOrEqual(16)
      expect(features((await greeted(appHost(FULL).host, ROUND)).port)).toEqual(NINE)
    })

    // The dial says it picks a usage-limit menu's row in its hello (#5326): the daemon names nothing more. A Pro's held pet
    // asks (#5643): the fifteenth.
    it('every name a welcome can carry is 15, under the 16 the dial reads, a dial that picks too', async () => {
      const all = features((await greeted(appHost({ ...FULL, playerLibrary: async () => [] }).host,
        { ...POD, needs: 'v1', needsPick: 'v1' })).port)
      expect(all).toEqual(['voice.draft', 'agents.refresh', 'player.library', 'resync', 'ask', 'form', 'selection', 'visit',
        'question.review', 'apps.switch', 'question.tier', 'needs', 'needsText', 'needsIgnore', 'settings'])
      expect(all.length).toBeLessThanOrEqual(16)
    })

    it('a host with no needsIgnore names needs and needsText, and not needsIgnore', async () => {
      const { session, port } = await greeted(appHost({ ...FULL, needsIgnore: undefined }).host)
      expect(features(port)).toEqual([...NINE.slice(0, 8), 'needs', 'needsText', 'settings'])
      expect(session.wantsNeeds).toBe(true)
    })

    it('is not named, nor on, with a host that has no rows', async () => {
      const { session, port } = await greeted(appHost({ ...FULL, needRows: undefined }).host)
      expect(features(port)).toEqual(NINE)
      expect(session.wantsNeeds).toBe(false)
    })

    it("is named in the greeting's log line", async () => {
      const log = vi.fn()
      await greeted(desk({ log }).host)
      expect(log.mock.calls.map(([line]) => line)).toContainEqual(expect.stringMatching(/caps appFilter,questionTier,needs$/))
    })

    it('is wanted while the dial that says it is connected', async () => {
      const { session, port } = await greeted(desk().host)
      expect(session.wantsNeeds).toBe(true)
      await port.close()
      expect(session.wantsNeeds).toBe(false)
    })

    it('ends with its port', async () => {
      const ports: LoopbackPort[] = []
      const session = new CableSession(desk().host, tmpLog(), async (onData, onClosed) => {
        const port = new LoopbackPort(onData, onClosed)
        ports.push(port)
        return port
      })
      onTestFinished(() => session.stop())
      session.start()
      await settled()
      ports[0].say(NEEDS)
      await settled()
      await ports[0].close()
      for (let i = 0; i < 3; i++) await tick()
      // Nothing has greeted on the new port: what it is, is not known, so the card waits for its greeting (#6157). A dial
      // there without needs gets it as a question, not as a row the last port's dial would have held.
      await session.question('a1', CARD, notice)
      expect(ofType(ports[1], 'question')).toEqual([])
      ports[1].say(ROUND)
      await settled()
      expect(ofType(ports[1], 'question')).toMatchObject([{ agentId: 'a1', id: CARD }])
    })

    it('is off for a dial without it that greets on the same port', async () => {
      const { host, state } = desk()
      const { session, port } = await greeted(host)
      state.rows = [needRow()]
      clear(port)
      port.say({ ...ROUND, mac: 'cc:dd' })
      await settled()
      await tick()
      expect(session.wantsNeeds).toBe(false)
      expect(ofType(port, 'needs')).toEqual([])
    })

    it('is neither wanted nor served before its greeting is answered', async () => {
      const { host, state, needRows } = desk()
      state.rows = [needRow()]
      const { session, port } = await connect(host)
      onTestFinished(() => session.stop())
      let answer!: () => void
      const answered = new Promise<void>((resolve) => { answer = resolve })
      const write = port.write.bind(port)
      port.write = async (bytes) => {
        await answered
        return write(bytes)
      }
      port.say(NEEDS)
      await settled()
      expect(session.wantsNeeds).toBe(false)
      await session.syncNeeds(true)
      expect(needRows).not.toHaveBeenCalled()
      answer()
      await settled()
      expect(session.wantsNeeds).toBe(true)
      expect(ofType(port, 'needs')).toHaveLength(1)
    })

    // A dial that draws an age past a day says needsAge (#5735): it is told a row's real age, up to 99 days. Any other
    // value, or none, is a dial told today's day at most, as the round dial and an older Pro are.
    it.each<[string, number, Record<string, unknown>]>([
      ['v1', 2_160_000, { needsAge: 'v1' }], ['absent', 86_400, {}], ['true', 86_400, { needsAge: true }],
      ['1', 86_400, { needsAge: 1 }], ['v2', 86_400, { needsAge: 'v2' }], ['empty', 86_400, { needsAge: '' }],
    ])('needsAge %s: a row of 25 days is told %d s old', async (_, ageS, says) => {
      const { host, state } = desk()
      state.rows = [needRow({ at: Date.now() - 25 * 86_400_000 })]
      const { session, port } = await greeted(host, { ...NEEDS, ...says })
      clear(port)
      await session.syncNeeds(true)
      expect(ofType(port, 'needs').at(-1)?.items).toMatchObject([{ id: '0a1b2c3d', ageS }])
    })

    it('needsAge is off for a dial without it that greets on the same port', async () => {
      const { host, state } = desk()
      state.rows = [needRow({ at: Date.now() - 25 * 86_400_000 })]
      const { session, port } = await greeted(host, { ...NEEDS, needsAge: 'v1' })
      port.say({ ...NEEDS, mac: 'cc:dd' })
      await settled()
      clear(port)
      await session.syncNeeds(true)
      expect(ofType(port, 'needs').at(-1)?.items).toMatchObject([{ id: '0a1b2c3d', ageS: 86_400 }])
    })

    // A dial that keeps twenty rows says needsRows (#5826); any other is told eight, and that they are all there is.
    const twenty = () => Array.from({ length: 20 }, (_, n) => needRow({ id: `${n}`.padStart(8, '0') }))
    it.each<[string, Record<string, unknown>]>([
      ['absent', {}], ['true', { needsRows: true }], ['20', { needsRows: 20 }], ['v2', { needsRows: 'v2' }],
    ])('needsRows %s: eight of twenty rows, in one frame', async (_, says) => {
      const { host, state } = desk()
      state.rows = twenty()
      const { session, port } = await greeted(host, { ...NEEDS, ...says })
      clear(port)
      await session.syncNeeds(true)
      const [frame, ...more] = ofType(port, 'needs')
      expect(more).toEqual([])
      expect(frame).toMatchObject({ total: 8 })
      expect(frame!.items).toHaveLength(8)
      for (const key of ['list', 'offset', 'more']) expect(frame).not.toHaveProperty(key)
    })

    it('needsRows v1: twenty rows in three frames of one list, and another number for the next', async () => {
      const { host, state } = desk()
      state.rows = twenty()
      const { session, port } = await greeted(host, { ...NEEDS, needsRows: 'v1' })
      clear(port)
      await session.syncNeeds(true)
      await session.syncNeeds(true)
      const frames = ofType(port, 'needs')
      expect(frames.map(({ total, offset, more, items }) => [total, offset, more, (items as unknown[]).length])).toEqual(
        [[20, 0, true, 8], [20, 8, true, 8], [20, 16, undefined, 4], [20, 0, true, 8], [20, 8, true, 8], [20, 16, undefined, 4]])
      const [first, second] = [frames.slice(0, 3), frames.slice(3)].map((list) => new Set(list.map(({ list: number }) => number)))
      expect([first!.size, second!.size]).toEqual([1, 1])
      expect([...second!]).not.toEqual([...first!])
    })
  })

  describe('needs.text (docs/plans/2026-12-02-notice-long-design.md, "The cable")', () => {
    const LONG = `Waiting · ${'Merge the branch once the checks pass, and say what failed. '.repeat(7)}· Suggest: yes`
    const SHORT = needRow({ id: '0a1b2c3e', agentId: 'a2', text: 'Waiting · Ship it?' })
    const ask = (port: LoopbackPort, id: unknown) => port.say({ t: 'needs.text', id })
    const said = (lines: string[]) => lines.filter((line) => line.startsWith('cable: needs.text'))

    /** A dial that says needs, greeted with a long card, a short one, a wait and a pane question; every log line kept. */
    async function shown(over: Partial<CableHost> = {}, says: Record<string, unknown> = NEEDS) {
      const lines: string[] = []
      const { host, state, needRows } = desk({ log: (line) => { lines.push(line) }, ...over })
      state.rows = [needRow({ full: LONG }), SHORT, waitRow(), paneRow()]
      const c = await greeted(host, says)
      clear(c.port)
      return { ...c, host, state, needRows, lines }
    }

    it('answers a card of the last frame with its whole text', async () => {
      const { port } = await shown()
      ask(port, '0a1b2c3d')
      await settled()
      expect(port.sent).toEqual([{ t: 'needs.text', id: '0a1b2c3d', text: LONG }])
    })

    it('answers a short card with its line', async () => {
      const { port } = await shown()
      ask(port, '0a1b2c3e')
      await settled()
      expect(port.sent).toEqual([{ t: 'needs.text', id: '0a1b2c3e', text: 'Waiting · Ship it?' }])
    })

    it.each<[string, unknown]>([
      ["a wait's", 'w0000001'], ["a pane's", 'q0000001'], ["an older frame's", '0a1b2c3f'], ['an unknown', 'nope'], ['a number', 42],
    ])('sends nothing for %s id, and logs a word, never the id', async (_, id) => {
      const { session, port, state, lines } = await shown()
      // A card the frame before held: the last frame is what the dial shows.
      state.rows = [needRow({ id: '0a1b2c3f' })]
      await session.syncNeeds(true)
      state.rows = [needRow({ full: LONG }), SHORT, waitRow(), paneRow()]
      await session.syncNeeds(true)
      clear(port)
      ask(port, id)
      await settled()
      expect(port.sent).toEqual([])
      expect(said(lines)).toEqual(['cable: needs.text · unknown'])
    })

    it('answers four a second, and drops a fifth with cable: needs.text · fast', async () => {
      const { port, lines } = await shown()
      for (let i = 0; i < 5; i++) ask(port, '0a1b2c3e')
      await settled()
      expect(ofType(port, 'needs.text')).toHaveLength(4)
      expect(said(lines)).toEqual(['cable: needs.text · fast'])
      vi.advanceTimersByTime(1_000)
      ask(port, '0a1b2c3e')
      await settled()
      expect(ofType(port, 'needs.text')).toHaveLength(5)
    })

    it('an ask for an unknown id counts toward the four', async () => {
      const { port, lines } = await shown()
      for (let i = 0; i < 4; i++) ask(port, 'nope')
      ask(port, '0a1b2c3d')
      await settled()
      expect(ofType(port, 'needs.text')).toEqual([])
      expect(said(lines)).toEqual(['cable: needs.text · unknown', 'cable: needs.text · fast'])
    })

    it('each log word is at most one line a second', async () => {
      const { port, lines } = await shown()
      for (let i = 0; i < 100; i++) {
        ask(port, 'nope')
        vi.advanceTimersByTime(9)
      }
      await settled()
      expect(said(lines)).toEqual(['cable: needs.text · unknown', 'cable: needs.text · fast'])
      vi.advanceTimersByTime(1_000)
      for (let i = 0; i < 100; i++) ask(port, 'nope')
      await settled()
      expect(said(lines)).toEqual(['cable: needs.text · unknown', 'cable: needs.text · fast',
        'cable: needs.text · unknown', 'cable: needs.text · fast'])
      expect(ofType(port, 'needs.text')).toEqual([])
    })

    it('a dial that never asks is sent no needs.text', async () => {
      const { session, port, state } = await shown()
      state.rows = [needRow({ full: LONG })]
      await session.syncNeeds(true)
      await tick()
      expect(ofType(port, 'needs')).toHaveLength(1)
      expect(ofType(port, 'needs.text')).toEqual([])
    })

    it('a dial that did not say needs is answered nothing', async () => {
      const { port, lines } = await shown({}, ROUND)
      for (let i = 0; i < 5; i++) ask(port, i < 4 ? '0a1b2c3d' : 'nope')
      await settled()
      expect(port.sent).toEqual([])
      expect(said(lines)).toEqual([])
    })

    it('an ask calls nothing of the host', async () => {
      const { port, host, needRows } = await shown()
      const spies = Object.entries(host).filter(([, value]) => typeof value === 'function').map(([key, value]) => {
        const spy = vi.fn(value as (...args: unknown[]) => unknown)
        ;(host as unknown as Record<string, unknown>)[key] = spy
        return [key, spy] as const
      })
      // The tail of the greeting's push reads the drawer: only what the ask sets off counts.
      await settled()
      for (const [, spy] of spies) spy.mockClear()
      needRows.mockClear()
      ask(port, '0a1b2c3d')
      await settled()
      expect(ofType(port, 'needs.text')).toHaveLength(1)
      expect(needRows).not.toHaveBeenCalled()
      expect(spies.filter(([, spy]) => spy.mock.calls.length).map(([key]) => key)).toEqual([])
    })
  })

  describe('needs.ignore (docs/plans/2026-12-11-pro-needs-ignore-design.md)', () => {
    const [CARD_ID, WAIT_ID, PANE_ID] = ['0a1b2c3d', 'w0000001', 'q0000001']
    const press = (port: LoopbackPort, id: unknown) => port.say({ t: 'needs.ignore', id })
    const said = (lines: string[]) => lines.filter((line) => line.startsWith('cable: needs.ignore'))
    /** Each needs frame's rows, by their ids. */
    const ids = (port: LoopbackPort) => ofType(port, 'needs').map((m) => (m.items as Array<{ id: string }>).map(({ id }) => id))

    /** A dial greeted with a card, a wait and a pane question, on a desk whose clear takes the row from its list and says
     *  whether it held it; every log line kept. The desk tells no dial of the change: what the dial is sent is its own. Its
     *  clock holds the session's timeouts: the answer owed to presses refused as too fast waits on one. */
    async function shown(over: Partial<CableHost> = {}, says: Record<string, unknown> = NEEDS) {
      const lines: string[] = []
      const needsIgnore = vi.fn((id: string, _kind: NeedRow['kind']) => {
        const held = d.state.rows.some((row) => row.id === id)
        d.state.rows = d.state.rows.filter((row) => row.id !== id)
        return held
      })
      const d = desk({ log: (line) => { lines.push(line) }, needsIgnore, ...over }, true)
      d.state.rows = [needRow(), waitRow(), paneRow()]
      const c = await greeted(d.host, says)
      clear(c.port)
      return { ...d, ...c, needsIgnore, lines }
    }

    it.each<[NeedRow['kind'], string]>([['card', CARD_ID], ['wait', WAIT_ID], ['pane', PANE_ID]])(
      "a %s's row is cleared by the host, and the dial is told its rows without it at once", async (kind, id) => {
        const { port, needsIgnore, lines } = await shown()
        press(port, id)
        await settled()
        expect(needsIgnore.mock.calls).toEqual([[id, kind]])
        expect(port.types()).toEqual(['needs'])
        expect(ids(port)[0]).toHaveLength(2)
        expect(ids(port)[0]).not.toContain(id)
        expect(said(lines)).toEqual([`cable: needs.ignore · ${kind}`])
        expect(lines.filter((line) => line.includes(id))).toEqual([])
      })

    it('a row the host finds gone or cleared already is logged unknown, and the dial is told its rows', async () => {
      const { port, needsIgnore, lines } = await shown()
      needsIgnore.mockReturnValueOnce(false)
      press(port, CARD_ID)
      await settled()
      expect(needsIgnore.mock.calls).toEqual([[CARD_ID, 'card']])
      expect(said(lines)).toEqual(['cable: needs.ignore · unknown'])
      expect(ids(port)).toEqual([[PANE_ID, WAIT_ID, CARD_ID]])
    })

    it('a second press of a row it cleared, before a frame without it, is logged unknown', async () => {
      const { port, needsIgnore, lines } = await shown()
      press(port, WAIT_ID)
      press(port, WAIT_ID)
      await settled()
      expect(needsIgnore.mock.results.map(({ value }) => value as boolean)).toEqual([true, false])
      expect(said(lines)).toEqual(['cable: needs.ignore · wait', 'cable: needs.ignore · unknown'])
      // The second press lands while the first's rows send still waits, so it joins that send (#5199).
      expect(ids(port)).toEqual([[PANE_ID, CARD_ID]])
    })

    it('presses back to back are each cleared and logged, and told their rows once, read after every clear', async () => {
      const { port, needsIgnore, needRows, lines } = await shown()
      needRows.mockClear()
      press(port, CARD_ID)
      press(port, WAIT_ID)
      await settled()
      expect(needsIgnore.mock.calls).toEqual([[CARD_ID, 'card'], [WAIT_ID, 'wait']])
      expect(said(lines)).toEqual(['cable: needs.ignore · card', 'cable: needs.ignore · wait'])
      expect(ids(port)).toEqual([[PANE_ID]])
      expect(needRows).toHaveBeenCalledTimes(1)
    })

    it.each<[string, unknown]>([
      ["an older frame's", '0a1b2c3f'], ['an unknown', 'nope'], ['an empty', ''], ['a 16 B', 'x'.repeat(16)],
      ['a number', 42], ['a null', null], ['a list', [CARD_ID]], ['no', undefined],
    ])('%s id is logged unknown, asks the host nothing, and the dial is told its rows', async (_, id) => {
      const { session, port, state, needsIgnore, lines } = await shown()
      // A card the frame before held: the last frame is what the dial shows.
      const rows = state.rows
      state.rows = [needRow({ id: '0a1b2c3f' })]
      await session.syncNeeds(true)
      state.rows = rows
      await session.syncNeeds(true)
      clear(port)
      press(port, id)
      await settled()
      expect(needsIgnore).not.toHaveBeenCalled()
      expect(said(lines)).toEqual(['cable: needs.ignore · unknown'])
      expect(ids(port)).toEqual([[PANE_ID, WAIT_ID, CARD_ID]])
    })

    it('a row on a host with no clear is logged unknown, and the dial is told its rows', async () => {
      const { port, lines } = await shown({ needsIgnore: undefined })
      press(port, CARD_ID)
      await settled()
      expect(said(lines)).toEqual(['cable: needs.ignore · unknown'])
      expect(ids(port)).toEqual([[PANE_ID, WAIT_ID, CARD_ID]])
    })

    it('a dial that did not say needs is logged unknown, asks the host nothing, and is sent no rows', async () => {
      const { port, needsIgnore, lines } = await shown({}, ROUND)
      press(port, CARD_ID)
      await settled()
      expect(needsIgnore).not.toHaveBeenCalled()
      expect(said(lines)).toEqual(['cable: needs.ignore · unknown'])
      expect(port.sent).toEqual([])
    })

    it('takes four a second, and a fifth is logged fast, asks the host nothing and is told its rows as its second ends', async () => {
      const { port, needsIgnore, lines } = await shown()
      needsIgnore.mockReturnValue(false)
      for (let i = 0; i < 5; i++) {
        press(port, CARD_ID)
        await settled()
      }
      expect(needsIgnore).toHaveBeenCalledTimes(4)
      expect(said(lines)).toEqual(['cable: needs.ignore · unknown', 'cable: needs.ignore · fast'])
      expect(ids(port)).toEqual(Array(4).fill([PANE_ID, WAIT_ID, CARD_ID]))
      vi.advanceTimersByTime(999)
      await settled()
      expect(ids(port)).toHaveLength(4)
      vi.advanceTimersByTime(1)
      await settled()
      expect(ids(port)).toEqual(Array(5).fill([PANE_ID, WAIT_ID, CARD_ID]))
      press(port, CARD_ID)
      await settled()
      expect(needsIgnore).toHaveBeenCalledTimes(5)
      expect(ids(port)).toHaveLength(6)
    })

    // A dial that loops: each press answered at once had the daemon build and queue a frame of up to 7,936 B for each,
    // some 2,000 a second (review of #5179). The presses refused in a second get one answer, as it ends.
    it('a dial that loops is told its rows at most five times a second: each press taken, and once as the second ends', async () => {
      const { port, needsIgnore, needRows } = await shown()
      needRows.mockClear()
      const start = performance.now()
      // Four of an id it no longer holds, answered at once; then a row the Pro dropped as it sent each press, refused.
      for (let i = 0; i < 100; i++) {
        press(port, i < 4 ? 'nope' : CARD_ID)
        await settled()
        vi.advanceTimersByTime(5)
      }
      await settled()
      expect(needsIgnore).not.toHaveBeenCalled()
      expect(ids(port)).toHaveLength(4)
      // The rows are read for each frame alone: none for a press refused. (The session's own tick reads them each second.)
      expect(needRows).toHaveBeenCalledTimes(4)
      vi.advanceTimersByTime(start + 999 - performance.now())
      await settled()
      expect(ids(port)).toHaveLength(4)
      vi.advanceTimersByTime(1)
      await settled()
      // The row its refused presses dropped is back.
      expect(ids(port)).toEqual(Array(5).fill([PANE_ID, WAIT_ID, CARD_ID]))
      await tick()
      expect(ids(port)).toHaveLength(5)
    })

    it('a dial that keeps looping is told its rows at most five times in each second', async () => {
      const { port } = await shown()
      const told: number[] = []
      for (let second = 0; second < 5; second++) {
        const before = ids(port).length
        for (let i = 0; i < 100; i++) {
          press(port, 'nope')
          vi.advanceTimersByTime(10)
          await settled()
        }
        told.push(ids(port).length - before)
      }
      expect(told).toEqual(Array(5).fill(5))
    })

    it.each(['unplugged', 'stopped'] as const)(
      'one timer holds the answer owed, none while no press was refused, and none once the dial is %s', async (how) => {
        const { session, port } = await shown()
        const timers = vi.getTimerCount()
        for (let i = 0; i < 4; i++) press(port, 'nope')
        await settled()
        expect(vi.getTimerCount()).toBe(timers)
        for (let i = 0; i < 96; i++) press(port, 'nope')
        await settled()
        expect(vi.getTimerCount()).toBe(timers + 1)
        const sent = ids(port).length
        if (how === 'stopped') await session.stop()
        else await port.close('unplugged')
        // The session's own tick goes with a stop.
        expect(vi.getTimerCount()).toBe(how === 'stopped' ? timers - 1 : timers)
        await tick()
        expect(ids(port)).toHaveLength(sent)
      })

    it('a press of an unknown id counts toward the four', async () => {
      const { port, needsIgnore, lines } = await shown()
      for (let i = 0; i < 4; i++) press(port, 'nope')
      press(port, CARD_ID)
      await settled()
      expect(needsIgnore).not.toHaveBeenCalled()
      expect(said(lines)).toEqual(['cable: needs.ignore · unknown', 'cable: needs.ignore · fast'])
    })

    it('each log word is at most one line a second', async () => {
      const { port, needsIgnore, lines } = await shown()
      needsIgnore.mockReturnValue(true)
      for (let i = 0; i < 100; i++) {
        press(port, i % 2 ? CARD_ID : 'nope')
        vi.advanceTimersByTime(9)
      }
      await settled()
      expect(said(lines)).toEqual(['cable: needs.ignore · unknown', 'cable: needs.ignore · card', 'cable: needs.ignore · fast'])
      vi.advanceTimersByTime(1_000)
      for (let i = 0; i < 100; i++) press(port, 'nope')
      await settled()
      expect(said(lines)).toEqual(['cable: needs.ignore · unknown', 'cable: needs.ignore · card', 'cable: needs.ignore · fast',
        'cable: needs.ignore · unknown', 'cable: needs.ignore · fast'])
    })

    it("its four a second and its log lines are its own, apart from needs.text's", async () => {
      const { port, needsIgnore, lines } = await shown()
      for (let i = 0; i < 5; i++) port.say({ t: 'needs.text', id: 'nope' })
      press(port, 'nope')
      press(port, CARD_ID)
      await settled()
      expect(needsIgnore.mock.calls).toEqual([[CARD_ID, 'card']])
      expect(lines.filter((line) => line.startsWith('cable: needs.'))).toEqual(['cable: needs.text · unknown',
        'cable: needs.text · fast', 'cable: needs.ignore · unknown', 'cable: needs.ignore · card'])
    })

    it('nothing reaches an agent: the host is asked its clear and the rows alone, and no question closes', async () => {
      const { session, port, host, needRows } = await shown({
        replyPin: vi.fn(), sendReply: vi.fn(), clarify: vi.fn(), spoke: vi.fn(), bringAgent: vi.fn(), routeInWindow: vi.fn(),
        voiceEnded: vi.fn(), markSeen: vi.fn(), readNotification: vi.fn(), answerReviewed: vi.fn(),
      })
      await session.question('h3', 'req-1', pane)
      const spies = Object.entries(host).filter(([, value]) => typeof value === 'function').map(([key, value]) => {
        const spy = vi.fn(value as (...args: unknown[]) => unknown)
        ;(host as unknown as Record<string, unknown>)[key] = spy
        return [key, spy] as const
      })
      await settled()
      for (const [, spy] of spies) spy.mockClear()
      needRows.mockClear()
      clear(port)
      for (const id of [CARD_ID, WAIT_ID, PANE_ID]) {
        press(port, id)
        await settled()
      }
      expect(spies.filter(([, spy]) => spy.mock.calls.length).map(([key]) => key).sort())
        .toEqual(['describe', 'log', 'needRows', 'needsIgnore'])
      expect(ids(port).at(-1)).toEqual([])
      expect(ofType(port, 'question.close')).toEqual([])
      expect(session.owedQuestions().map(({ id }) => id)).toEqual(['req-1'])
    })

    it("a round dial's question for that pane question stays open after another dial's press", async () => {
      const { host, port, needsIgnore } = await shown()
      const round = await greeted(host, { ...ROUND, mac: 'cc:dd' })
      await round.session.question('h3', 'req-1', pane)
      expect(ofType(round.port, 'question').map(({ id }) => id)).toEqual(['req-1'])
      clear(round.port)
      press(port, PANE_ID)
      await settled()
      await tick()
      expect(needsIgnore.mock.calls).toEqual([[PANE_ID, 'pane']])
      expect(ofType(round.port, 'question.close')).toEqual([])
      expect(round.session.owedQuestions().map(({ id }) => id)).toEqual(['req-1'])
    })
  })

  // Send on Claude Code's usage-limit menu's row (#5326): the dial names the row and the choice; the host answers the pane.
  describe('needs.pick (#5326)', () => {
    const MENU_ID = 'q0000002'
    const OPTS: MenuOpt[] = [{ key: 'stop', label: 'Stop and wait' }, { key: 'wait', label: 'Wait, then continue at 15:50' },
      { key: 'upgrade', label: 'Upgrade' }]
    const QUOTA_ID = 'u0000002'
    const menuRow = () => needRow({ id: MENU_ID, agentId: 'h4', text: 'Usage limit reached · Resets 15:50', kind: 'pane', act: 'm',
      opts: OPTS, where: 'Harness', pick: true })
    /** The quota row the menu stands for on a dial that picks: a dial that does not keeps it. */
    const quotaRow = () => needRow({ id: QUOTA_ID, agentId: 'h4', text: 'Usage limit reached · Resets 15:50', kind: 'pane', act: 'v',
      where: 'Harness', pick: false })
    /** A Pro that says it picks a menu's row (#5326). */
    const PICKS = { ...NEEDS, needsPick: 'v1' }
    const pick = (port: LoopbackPort, id: unknown, key: unknown) => port.say({ t: 'needs.pick', id, key })
    const said = (lines: string[]) => lines.filter((line) => line.startsWith('cable: needs.pick'))
    const ids = (port: LoopbackPort) => ofType(port, 'needs').map((m) => (m.items as Array<{ id: string }>).map(({ id }) => id))

    async function shown(over: Partial<CableHost> = {}, says: Record<string, unknown> = PICKS) {
      const lines: string[] = []
      const needsPick = vi.fn((_id: string, _key: string) => true)
      const d = desk({ log: (line) => { lines.push(line) }, needsPick, ...over }, true)
      d.state.rows = [needRow(), menuRow(), quotaRow()]
      const c = await greeted(d.host, says)
      clear(c.port)
      return { ...d, ...c, needsPick, lines }
    }

    it('a dial that picks is sent the menu row with act m and its choices, and not the quota row it stands for', async () => {
      const { session, port } = await shown()
      await session.syncNeeds(true)
      const items = ofType(port, 'needs').at(-1)?.items as Array<Record<string, unknown>>
      expect(items.map(({ id }) => id)).toEqual([MENU_ID, '0a1b2c3d'])
      expect(items[0]).toMatchObject({ id: MENU_ID, act: 'm', opts: OPTS })
      expect(items[0]).not.toHaveProperty('pick')
    })

    // Today's Pro and Max say needs and not needsPick: they keep today's quota row, and no menu row reaches them.
    it.each<[string, Record<string, unknown>]>([['an old Pro', { ...POD, needs: 'v1' }],
      ['an old Max', { ...POD, board: 'max', hw: 'harness-max', needs: 'v1' }], ['an old round dial', NEEDS],
      ['a dial that says needsPick in another word', { ...NEEDS, needsPick: 'v2' }]])(
      '%s is sent the quota row as today and no menu row, and its needs.pick asks the host nothing', async (_, says) => {
        const { session, port, needsPick, lines } = await shown({}, says)
        await session.syncNeeds(true)
        const items = ofType(port, 'needs').at(-1)?.items as Array<Record<string, unknown>>
        expect(items.map(({ id }) => id)).toEqual([QUOTA_ID, '0a1b2c3d'])
        expect(items[0]).toMatchObject({ act: 'v', kind: 'pane', text: 'Usage limit reached · Resets 15:50' })
        expect(items[0]).not.toHaveProperty('opts')
        clear(port)
        pick(port, MENU_ID, 'stop')
        pick(port, QUOTA_ID, 'stop')
        await settled()
        expect(needsPick).not.toHaveBeenCalled()
        expect(said(lines)).toEqual(['cable: needs.pick · unknown'])
      })

    it('an old dial and one that picks, side by side, each have their own row', async () => {
      const { host, port } = await shown()
      const old = await greeted(host, { ...NEEDS, mac: 'cc:dd' })
      clear(port)
      clear(old.port)
      const last = (of: LoopbackPort) => (ofType(of, 'needs').at(-1)?.items as Array<{ id: string }>).map(({ id }) => id)
      port.say({ t: 'agents.list' })
      old.port.say({ t: 'agents.list' })
      await settled()
      expect([last(port), last(old.port)]).toEqual([[MENU_ID, '0a1b2c3d'], [QUOTA_ID, '0a1b2c3d']])
    })

    it.each(['stop', 'wait', 'upgrade'])('%s on the menu row goes to the host, and the dial is told its rows at once', async (key) => {
      const { port, needsPick, lines } = await shown()
      pick(port, MENU_ID, key)
      await settled()
      expect(needsPick.mock.calls).toEqual([[MENU_ID, key]])
      expect(port.types()).toEqual(['needs'])
      expect(said(lines)).toEqual([`cable: needs.pick · ${key}`])
      expect(lines.filter((line) => line.includes(MENU_ID))).toEqual([])
    })

    it('a pick the host does not take is logged unknown, and the dial is told its rows', async () => {
      const { port, needsPick, lines } = await shown()
      needsPick.mockReturnValueOnce(false)
      pick(port, MENU_ID, 'stop')
      await settled()
      expect(said(lines)).toEqual(['cable: needs.pick · unknown'])
      expect(ids(port)).toEqual([[MENU_ID, '0a1b2c3d']])
    })

    it.each<[string, unknown, unknown]>([
      ["a card's row", '0a1b2c3d', 'stop'], ['an unknown row', 'q0000009', 'stop'], ['an unknown key', MENU_ID, 'later'],
      ['a number key', MENU_ID, 1], ['no key', MENU_ID, undefined], ['a number id', 42, 'stop'],
    ])('%s is logged unknown, asks the host nothing, and the dial is told its rows', async (_, id, key) => {
      const { port, needsPick, lines } = await shown()
      pick(port, id, key)
      await settled()
      expect(needsPick).not.toHaveBeenCalled()
      expect(said(lines)).toEqual(['cable: needs.pick · unknown'])
      expect(ids(port)).toEqual([[MENU_ID, '0a1b2c3d']])
    })

    it('a dial that did not say needs asks the host nothing, and is sent no rows', async () => {
      const { port, needsPick, lines } = await shown({}, ROUND)
      pick(port, MENU_ID, 'stop')
      await settled()
      expect(needsPick).not.toHaveBeenCalled()
      expect(said(lines)).toEqual(['cable: needs.pick · unknown'])
      expect(port.sent).toEqual([])
    })

    it('takes four a second, apart from the ✕ presses, and a fifth is logged fast and told its rows as its second ends', async () => {
      const { port, needsPick, lines } = await shown()
      for (let i = 0; i < 4; i++) port.say({ t: 'needs.ignore', id: 'nope' })
      for (let i = 0; i < 5; i++) {
        pick(port, MENU_ID, 'stop')
        await settled()
      }
      expect(needsPick).toHaveBeenCalledTimes(4)
      expect(said(lines)).toEqual(['cable: needs.pick · stop', 'cable: needs.pick · fast'])
      const sent = ids(port).length
      vi.advanceTimersByTime(1_000)
      await settled()
      expect(ids(port)).toHaveLength(sent + 1)
    })
  })

  // No board is told a row's app: only the Pro's and the Max's Inbox mode showed it, and the mode is gone (#5339).
  describe("the rows' fields", () => {
    const P4: Array<[string, Record<string, unknown>]> = [
      ['a Pro', { ...POD, needs: 'v1' }], ['a Max', { ...POD, board: 'max', hw: 'harness-max', needs: 'v1' }],
    ]

    it.each(P4)("a P4 board's needs rows carry no app: %s", async (_, says) => {
      const { host, state } = desk()
      state.rows = [{ ...waitRow(), newAt: undefined }]
      const { port } = await greeted(host, says)
      const [row] = ofType(port, 'needs')[0].items as object[]
      expect(row).toEqual({
        id: 'w0000001', agentId: 'a2', name: 'Device firmware voice', machine: 'Mac', engine: 'codex', text: 'Run the tests?', ageS: 0,
        kind: 'wait', act: '', where: 'Ghostty',
      })
      expect(row).not.toHaveProperty('app')
    })

    it("a round dial's frame is byte for byte as before", async () => {
      const { host, state } = desk()
      state.rows = [needRow({ newAt: undefined })]
      const { port } = await greeted(host)
      expect(JSON.stringify(ofType(port, 'needs')[0])).toBe('{"t":"needs","total":1,"items":[{"id":"0a1b2c3d","agentId":"a1","name":"Fix login screen",'
        + '"machine":"Mac","engine":"claude","text":"Waiting · Merge it?","ageS":0,"kind":"card","act":"","where":"Orca"}]}')
    })
  })

  describe('the list', () => {
    it('comes at the attach after the lists and the drawer, and before the questions asked meanwhile', async () => {
      const { host, state } = desk()
      state.rows = [needRow({ newAt: undefined })]
      const c = await connect(host)
      onTestFinished(() => c.session.stop())
      host.onDialAttached = () => { void c.session.question('h3', 'req-1', pane) }
      c.port.say(NEEDS)
      await settled()
      expect(only(c.port, 'welcome', 'machines.end', 'swarms', 'agents.end', 'notif.replace', 'needs', 'question'))
        .toEqual(['welcome', 'machines.end', 'swarms', 'agents.end', 'notif.replace', 'needs', 'question'])
      expect(ofType(c.port, 'needs')).toEqual([{ t: 'needs', total: 1, items: [{
        id: '0a1b2c3d', agentId: 'a1', name: 'Fix login screen', machine: 'Mac', engine: 'claude', text: 'Waiting · Merge it?', ageS: 0,
        kind: 'card', act: '', where: 'Orca',
      }] }])
    })

    it('is said at the attach when it is empty', async () => {
      const { port } = await greeted(desk().host)
      expect(ofType(port, 'needs')).toEqual([{ t: 'needs', total: 0, items: [] }])
    })

    it('is not said while the dial greets: not by the tick, by the host, nor by the dial asking for its lists', async () => {
      let land!: () => void
      const { host, state } = desk({ onDialAttached: () => new Promise<void>((resolve) => { land = resolve }) })
      const { session, port } = await greeted(host)
      state.rows = [needRow()]
      port.say({ t: 'agents.list' })
      await settled()
      await tick()
      await session.syncNeeds(true)
      expect(ofType(port, 'needs')).toEqual([])
      state.rows = [needRow()]
      land()
      await settled()
      // It rang while the dial greeted: the greeting's push says it, after its drawer, and only it.
      expect(only(port, 'agents.end', 'notif.replace', 'needs').slice(-3)).toEqual(['agents.end', 'notif.replace', 'needs'])
      expect(marks(port)).toEqual([['0a1b2c3d r t']])
    })

    it('one on its way as the dial greets anew waits for the push too', async () => {
      const { host, state } = desk()
      const { session, port } = await greeted(host)
      clear(port)
      const { pushed, release } = heldPush(session, host)
      const said = session.syncNeeds(true)
      let land!: () => void
      host.onDialAttached = () => new Promise<void>((resolve) => { land = resolve })
      port.say({ ...NEEDS, fw: '0.1.7' })
      await settled()
      state.rows = [needRow()]
      release()
      await Promise.all([pushed, said])
      expect(ofType(port, 'needs')).toEqual([])
      land()
      await settled()
      expect(marks(port)).toEqual([['0a1b2c3d r t']])
    })

    it('goes on the push chain, with the rows as they are at its turn', async () => {
      const { host, state } = desk()
      const { session, port } = await greeted(host)
      clear(port)
      const { pushed, release } = heldPush(session, host)
      const said = session.syncNeeds()
      await settled()
      expect(port.types()).toEqual([])
      state.rows = [needRow()]
      release()
      await Promise.all([pushed, said])
      expect(port.types()).toEqual(['machines.begin', 'machine', 'machines.end', 'needs'])
      expect(marks(port)).toEqual([['0a1b2c3d r t']])
    })

    it('is said at once when the host says it changed, and once', async () => {
      const { host, state } = desk()
      const { session, port } = await greeted(host)
      clear(port)
      state.rows = [needRow()]
      await session.syncNeeds()
      expect(port.types()).toEqual(['needs'])
      expect(marks(port)).toEqual([['0a1b2c3d r t']])
      await session.syncNeeds()
      expect(ofType(port, 'needs')).toHaveLength(1)
      await session.syncNeeds(true)
      expect(marks(port)).toEqual([['0a1b2c3d r t'], ['0a1b2c3d t']])
    })

    // The Pro's link loses bytes, and a list unchanged is not said again: a lost one is said at its resync (A4).
    it("a Pro's resync sends its rows again, a ring not twice", async () => {
      const { host, state } = desk()
      const { port } = await greeted(host, { ...POD, needs: 'v1' })
      clear(port)
      state.rows = [needRow()]
      await tick()
      expect(marks(port)).toEqual([['0a1b2c3d r t']])
      const texts = ofType(port, 'needs').map((m) => (m.items as Array<{ text: string }>).map(({ text }) => text))
      clear(port)
      port.say({ t: 'resync' })
      await settled()
      expect(marks(port)).toEqual([['0a1b2c3d t']])
      expect(ofType(port, 'needs').map((m) => (m.items as Array<{ text: string }>).map(({ text }) => text))).toEqual(texts)
      clear(port)
      port.say({ t: 'resync' })
      await settled()
      expect(ofType(port, 'needs')).toEqual([])
    })

    it('is said by the tick when a row changed, and not for its ages alone', async () => {
      const { host, state } = desk()
      state.rows = [needRow()]
      const { port } = await greeted(host)
      clear(port)
      for (let i = 0; i < 4; i++) await tick()
      expect(ofType(port, 'needs')).toEqual([])
      state.rows = [{ ...state.rows[0], text: 'Waiting · Merge it now?' }]
      await tick()
      expect(ofType(port, 'needs')).toMatchObject([{ total: 1, items: [{ text: 'Waiting · Merge it now?', ageS: 5 }] }])
      state.rows = []
      await tick()
      expect(ofType(port, 'needs').slice(1)).toEqual([{ t: 'needs', total: 0, items: [] }])
    })

    it('a keepalive says nothing again', async () => {
      const { host, state } = desk()
      state.rows = [needRow()]
      const { port } = await greeted(host)
      clear(port)
      port.say(NEEDS)
      await settled()
      expect(port.types()).toContain('welcome')
      await tick()
      expect(ofType(port, 'needs')).toEqual([])
    })

    it('one on its way as a keepalive no longer says needs is not sent', async () => {
      const { host, needRows } = desk()
      const { session, port } = await greeted(host)
      const { pushed, release } = heldPush(session, host)
      const said = session.syncNeeds(true)
      clear(port)
      needRows.mockClear()
      port.say(ROUND)
      await settled()
      release()
      await Promise.all([pushed, said])
      expect(ofType(port, 'needs')).toEqual([])
      expect(needRows).not.toHaveBeenCalled()
    })

    it('name each agent and its machine as the dial keeps them, half an emoji as ?', async () => {
      const { host, state } = desk({ describe: () => ({ name: `\ud83d${'n'.repeat(60)}`, engine: '', machine: `m ${'m'.repeat(60)}` }) })
      state.rows = [needRow()]
      const { port } = await greeted(host)
      expect(ofType(port, 'needs')[0].items).toMatchObject([{ name: `?${'n'.repeat(38)}`, machine: `m ${'m'.repeat(37)}` }])
    })

    // A dial that rebooted with its port open greets as a keepalive and asks for its lists.
    it("the dial's own agents.list says every row again, with no ring and no take; one that comes later has both", async () => {
      const { host, state } = desk()
      const { session, port } = await greeted(host)
      state.rows = [needRow()]
      await session.syncNeeds()
      expect(marks(port)).toEqual([[], ['0a1b2c3d r t']])
      await tick()
      clear(port)
      port.say({ t: 'agents.list' })
      await settled()
      expect(only(port, 'agents.end', 'notif.replace', 'needs')).toEqual(['agents.end', 'notif.replace', 'needs'])
      expect(marks(port)).toEqual([['0a1b2c3d']])
      state.rows = [...state.rows, waitRow()]
      await tick()
      expect(marks(port)).toEqual([['0a1b2c3d'], ['w0000001 r t', '0a1b2c3d']])
    })

    // A dial asks for its lists as it greets, while the greeting's own push still waits for the reads its attach started:
    // it holds no row to lose, and that push is yet to say them.
    it('a row that comes between its greeting and its own agents.list rings and takes the screen', async () => {
      let landed!: () => void
      const reads = new Promise<void>((resolve) => { landed = resolve })
      const { host, state } = desk({ onDialAttached: () => reads })
      const { port } = await greeted(host)
      vi.advanceTimersByTime(10)
      state.rows = [needRow()]
      vi.advanceTimersByTime(10)
      port.say({ t: 'agents.list' })
      await settled()
      expect(marks(port)).toEqual([])
      landed()
      await settled()
      expect(marks(port)).toEqual([['0a1b2c3d r t']])
    })

    it('nor does its agents.list ring a row that came before any frame said it (P8)', async () => {
      const { host, state } = desk()
      const { port } = await greeted(host)
      clear(port)
      state.rows = [needRow()]
      vi.advanceTimersByTime(10)
      port.say({ t: 'agents.list' })
      await settled()
      expect(marks(port)).toEqual([['0a1b2c3d']])
    })

    it('its agents.list says them after its drawer, though a frame went meanwhile', async () => {
      const { host, state } = desk()
      state.rows = [needRow()]
      const { session, port } = await greeted(host)
      clear(port)
      port.say({ t: 'agents.list' })
      await session.syncNeeds()
      await settled()
      expect(only(port, 'machines.end', 'agents.end', 'notif.replace', 'needs'))
        .toEqual(['machines.end', 'needs', 'agents.end', 'notif.replace', 'needs'])
    })

    it('a dial that greets anew has every row, with no ring and no take', async () => {
      const { host, state } = desk()
      const { session, port } = await greeted(host)
      state.rows = [needRow()]
      await session.syncNeeds()
      await tick()
      clear(port)
      port.say({ ...NEEDS, fw: '0.1.7' })
      await settled()
      expect(marks(port)).toEqual([['0a1b2c3d']])
    })
  })

  describe('what it takes the place of', () => {
    /** A dial that greeted, with a card, a wait and a pane question asked of it. */
    async function asked(says: Record<string, unknown> = NEEDS) {
      const d = desk()
      const c = await greeted(d.host, says)
      d.state.asked = [unread('a1', notice[0].q), unread('a2', prompt[0].q)]
      d.state.rows = [needRow(), waitRow(), paneRow()]
      await c.session.question('a1', CARD, notice)
      await c.session.question('a2', WAIT, prompt)
      await c.session.question('h3', 'req-1', pane)
      return { ...d, ...c }
    }
    const rows = (port: LoopbackPort) => ofType(port, 'notif.replace').map((m) =>
      (m.items as Array<{ agentId: string; question: boolean }>).map(({ agentId, question }) => `${agentId}${question ? ' ?' : ''}`))

    it('a card and a wait are not asked of it: a pane question is, once', async () => {
      const { session, port } = await asked()
      expect(ofType(port, 'question').map((m) => m.id)).toEqual(['req-1'])
      await session.question('a1', CARD, notice)
      await session.question('a2', WAIT, prompt)
      await session.question('h3', 'req-1', pane)
      await tick()
      expect(ofType(port, 'question').map((m) => m.id)).toEqual(['req-1'])
      expect(marks(port)).toEqual([[], ['q0000001 r t', 'w0000001 r t', '0a1b2c3d r t']])
    })

    it.each<[string, (session: CableSession, port: LoopbackPort) => Promise<void> | void]>([
      ['a drawer that names nothing', (session) => session.replaceNotifications([])],
      ['a drawer of its own', (session) => session.replaceNotifications()],
      ['a drawer of news', (session) => session.replaceNotifications([unread('a1', 'Merged.', false), unread('a2', 'Built.', false)])],
      ["the dial's agents.list", (_, port) => port.say({ t: 'agents.list' })],
      ['a resync', (_, port) => port.say({ t: 'resync' })],
      ['a turn that starts and ends', async (session) => {
        await session.turnStarted('a1', 'Working')
        await session.turnDone('a1')
        await session.summary('a2', 'Built.', 'Built.')
      }],
      ['another greeting', (_, port) => port.say({ ...NEEDS, fw: '0.1.7' })],
    ])('%s rings none of them later, nor files one as a row', async (_, change) => {
      const { session, port } = await asked()
      clear(port)
      await change(session, port)
      await settled()
      await session.question('a1', CARD, notice)
      await session.question('a2', WAIT, prompt)
      await session.replaceNotifications()
      await tick()
      expect(ofType(port, 'question').map((m) => m.agentId)).not.toContain('a1')
      expect(ofType(port, 'question').map((m) => m.agentId)).not.toContain('a2')
      expect(rows(port).flat()).not.toContain('a1 ?')
      expect(rows(port).flat()).not.toContain('a2 ?')
      expect(rows(port).at(-1)).toEqual(['h3 ?'])
    })

    it('a card restored after the devices restarted is no row of its drawer', async () => {
      const { host, state } = desk()
      const c = await connect(host)
      onTestFinished(() => c.session.stop())
      state.asked = [unread('a1', notice[0].q)]
      state.rows = [needRow({ newAt: undefined })]
      host.onDialAttached = () => { void c.session.hold('a1', CARD, notice) }
      c.port.say(NEEDS)
      await settled()
      await c.session.replaceNotifications()
      expect(rows(c.port)).toEqual([[], []])
      expect(ofType(c.port, 'question')).toEqual([])
      expect(marks(c.port)).toEqual([['0a1b2c3d']])
    })

    it("its drawer keeps the news of an agent that asks, which the others' does not", async () => {
      const old = await asked(ROUND)
      old.state.news = [unread('a1', 'Merged the branch.', false)]
      clear(old.port)
      await old.session.replaceNotifications()
      expect(rows(old.port)).toEqual([['h3 ?', 'a1 ?', 'a2 ?']])
      vi.useRealTimers()
      const { session, port, state } = await asked()
      state.news = [unread('a1', 'Merged the branch.', false)]
      clear(port)
      await session.replaceNotifications()
      expect(rows(port)).toEqual([['h3 ?', 'a1']])
    })

    it('asks the host for the drawer as itself: at the attach, at its agents.list, at a resync, and when it is told with no list', async () => {
      const { listUnread, session, port } = await asked()
      port.say({ t: 'agents.list' })
      await settled()
      port.say({ t: 'resync' })
      await settled()
      await session.replaceNotifications()
      expect(listUnread.mock.calls).toEqual([[{ needs: true }], [{ needs: true }], [{ needs: true }], [{ needs: true }]])
    })

    it('a Pro given its card back after a turn asks the host as itself', async () => {
      const { listUnread, session, port } = await asked(POD)
      listUnread.mockClear()
      await session.turnStarted('a1', 'Working')
      expect(listUnread.mock.calls).toEqual([[{ needs: false }]])
      expect(rows(port).at(-1)).toEqual(['h3 ?', 'a1 ?', 'a2 ?'])
    })

    it('still holds them for a dial plugged in beside it, reads them, and closes them', async () => {
      const { session, port } = await asked()
      expect(session.owedQuestions().map(({ id }) => id)).toEqual([CARD, WAIT, 'req-1'])
      port.say({ t: 'question.read', agentId: 'a1', requestId: 'r1' })
      await settled()
      expect(ofType(port, 'question.state')).toMatchObject([{ ok: true, id: CARD }])
      await session.questionClose('a1', CARD)
      expect(ofType(port, 'question.close')).toEqual([{ t: 'question.close', agentId: 'a1', id: CARD }])
      expect(session.owedQuestions().map(({ id }) => id)).toEqual([WAIT, 'req-1'])
    })
  })

  describe("a tap's row", () => {
    const opened = (host: CableHost) => vi.mocked(host.openAgent).mock.calls

    it.each(['0a1b2c3d', 'q0011aabb', 'x', 'x'.repeat(15), 'é'.repeat(7)])('%s is handed on', async (id) => {
      const { host } = desk()
      const { port } = await greeted(host)
      port.say({ t: 'agent.open', agentId: 'a2', id })
      port.say({ t: 'agent.open', agentId: 'a2', id, reason: 'question' })
      await settled()
      expect(opened(host)).toEqual([['a2', undefined, id], ['a2', 'question', id]])
    })

    it.each<[string, unknown]>([
      ['absent', undefined], ['empty', ''], ['16 bytes', 'x'.repeat(16)], ['16 bytes of 8 letters', 'é'.repeat(8)], ['a number', 7], ['null', null],
    ])('%s is a tap with none', async (_, id) => {
      const { host } = desk()
      const { port } = await greeted(host)
      port.say({ t: 'agent.open', agentId: 'a2', ...(id !== undefined && { id }) })
      await settled()
      expect(opened(host)).toEqual([['a2', undefined]])
    })

    // #4686: the Pro's agent.open is its swipe. One with a row id is a tap on a Needs you card: the Pro stays where it was.
    it("a Pro's agent.open with a row id is a tap, not a swipe: a Harness agent's moves no focus record", async () => {
      const recorded: string[] = []
      const { host } = desk({ turned: () => { recorded.push(session.focusRecorded()) } })
      const { session, port } = await greeted(host, POD)
      port.say({ t: 'agent.open', agentId: 'a2' })
      await settled()
      clear(port)
      port.say({ t: 'agent.open', agentId: 'h3', id: '0a1b2c3d' })
      await settled()
      expect(recorded).toEqual(['a2'])
      expect(session.focusRecorded()).toBe('a2')
      expect(ofType(port, 'focus')).toEqual([])
      // Its ✕ ends a card the tap cannot open (#6459).
      expect(opened(host)).toEqual([['a2', undefined], ['h3', undefined, '0a1b2c3d', false, true]])
    })

    // No window focus brings the Pro to an agent in another app, so the card's open does, as a round dial's tap does
    // (PM, 2026-12-03): the record moves with that focus, and the tap is still no swipe.
    it("a Pro's tap on the card of an agent in another app brings it forward: focus sent, recorded, no swipe", async () => {
      const turned = vi.fn()
      const { host } = desk({ turned, hostOf: (id) => (id === 'h3' ? 'ghostty' : undefined) })
      const { session, port } = await greeted(host, { ...POD, needs: 'v1' })
      clear(port)
      port.say({ t: 'agent.open', agentId: 'h3', id: '0a1b2c3d' })
      await settled()
      expect(opened(host)).toEqual([['h3', undefined, '0a1b2c3d', false, true]])
      expect(ofType(port, 'focus')).toEqual([{ t: 'focus', agentId: 'h3' }])
      expect(session.focusRecorded()).toBe('h3')
      expect(turned).not.toHaveBeenCalled()
    })

    // Its hello never says swarms members-v1, so its agent.open without id was never a move. A card's tap, with the row
    // id, shows the card's agent on the dial (#4764), so the record follows it; it is still no swipe. ROUND's firmware is
    // older than #4764 and sends the very same tap: the move keys on the frame, not on a version or a hello key.
    it("a round dial's agent.open moves the focus record only with a row id, and never as a swipe", async () => {
      const turned = vi.fn()
      const { host } = desk({ turned })
      const { session, port } = await greeted(host, ROUND)
      const before = session.focusRecorded()
      port.say({ t: 'agent.open', agentId: 'a2' })
      await settled()
      expect(session.focusRecorded()).toBe(before)
      port.say({ t: 'agent.open', agentId: 'h3', id: '0a1b2c3d' })
      await settled()
      expect(session.focusRecorded()).toBe('h3')
      expect(turned).not.toHaveBeenCalled()
    })

    // Diego 2026-12-06: the round dial's card tap showed a2 while the record kept a1, so the next push moved the face back
    // to a1 and the dial's scroll went to a1's terminal. An open that fails sends no focus of its own.
    it("a round dial's card tap keeps the dial on the card's agent through a failed open and the next push", async () => {
      const dialShows = vi.fn<NonNullable<CableHost['dialShows']>>()
      const { host } = desk({ dialShows, openAgent: vi.fn(async () => ({ ok: false as const, line: { kind: 'not_opened' as const, app: 'harness' } })) })
      const { session, port } = await greeted(host, ROUND)
      session.recordFocus('a1')
      clear(port)
      port.say({ t: 'agent.open', agentId: 'a2', id: '0a1b2c3d' })
      await settled()
      await session.syncAgents(true)
      expect(ofType(port, 'focus')).toEqual([{ t: 'focus', agentId: 'a2' }])
      expect(session.focusRecorded()).toBe('a2')
      expect(dialShows.mock.calls.at(-1)?.[2]).toBe('a2')
    })

    // The round firmware before #4764 does not move on a card tap: it reaches the card's agent on the focus the window's
    // follow sends.
    it("a round dial's card tap still lets the window's follow send its focus", async () => {
      const { host } = desk()
      const { session, port } = await greeted(host, ROUND)
      session.recordFocus('a1')
      clear(port)
      port.say({ t: 'agent.open', agentId: 'a2', id: '0a1b2c3d' })
      await settled()
      await session.followApp('mac-local', 'a2')
      expect(ofType(port, 'focus')).toContainEqual({ t: 'focus', agentId: 'a2' })
    })

    // A question that opened by itself is no tap of the person's, and an agent off the ring is no face the dial can show.
    it("a round dial's open of a question, or of an agent off its ring, moves no focus record", async () => {
      const dialShows = vi.fn<NonNullable<CableHost['dialShows']>>()
      const { host } = desk({ dialShows })
      const { session, port } = await greeted(host, ROUND)
      port.say({ t: 'focus', agentId: 'a1' })
      await settled()
      dialShows.mockClear()
      port.say({ t: 'agent.open', agentId: 'a2', id: '0a1b2c3d', reason: 'question' })
      port.say({ t: 'agent.open', agentId: 'z9', id: '0a1b2c3d' })
      await settled()
      expect(session.focusRecorded()).toBe('a1')
      expect(dialShows).not.toHaveBeenCalled()
    })

    // The card's agent is the one on the face, which a tap does not move: the window's follow to it is the window following
    // the dial, and says nothing (follow), as before the tap.
    it("a round dial's tap on the card of the agent it shows leaves the window's follow nothing to send", async () => {
      const { host } = desk()
      const { session, port } = await greeted(host, ROUND)
      port.say({ t: 'focus', agentId: 'a2' })
      await settled()
      clear(port)
      port.say({ t: 'agent.open', agentId: 'a2', id: '0a1b2c3d' })
      await settled()
      await session.followApp('mac-local', 'a2')
      expect(ofType(port, 'focus')).toEqual([])
      expect(session.focusRecorded()).toBe('a2')
    })
  })

  describe('a list that throws', () => {
    it("is this dial's fault at a tick, after its lists, and the next one is said", async () => {
      const onFault = vi.fn()
      const { host, state } = desk({ onFault })
      const { session, port } = await greeted(host)
      state.rows = [needRow()]
      const read = host.needRows!
      host.needRows = () => { throw new Error('no rows') }
      clear(port)
      host.listAgents = async () => THREE.slice(0, 2)
      await tick()
      expect(port.types()).toContain('agents.end')
      expect(onFault.mock.calls).toEqual([[expect.objectContaining({ message: 'no rows' }), false]])
      await expect(session.syncNeeds()).rejects.toThrow('no rows')
      host.needRows = read
      await tick()
      expect(marks(port)).toEqual([['0a1b2c3d r t']])
      expect(port.isOpen).toBe(true)
    })

    it('at the attach costs the dial no question', async () => {
      const { host } = desk({ needRows: () => { throw new Error('no rows') }, onFault: vi.fn() })
      const c = await connect(host)
      onTestFinished(() => c.session.stop())
      host.onDialAttached = () => { void c.session.question('h3', 'req-1', pane) }
      c.port.say(NEEDS)
      await settled()
      expect(ofType(c.port, 'question')).toMatchObject([{ agentId: 'h3', id: 'req-1' }])
      expect(ofType(c.port, 'notif.replace')).toHaveLength(1)
      expect(host.onFault).toHaveBeenCalledTimes(1)
    })
  })

  // Recorded from the commit before the capability (3ba7cbcd82): what each dial was sent then, byte for byte.
  describe('old and new', () => {
    const welcome = (...features: string[]) => '{"t":"welcome","proto":3,"app":"harness","machine":{"id":"mac-local","name":"MacBook Pro"},' +
      `"selected":"mac-local","voiceLang":"en","features":${JSON.stringify(features)}}`
    const LISTS = [
      '{"t":"machines.begin"}',
      '{"t":"machine","id":"mac-local","name":"MacBook Pro","state":"ready","local":true}',
      '{"t":"machines.end","selected":"mac-local","source":"backend"}',
      '{"t":"swarms","selected":"","items":[],"tiles":[]}',
      '{"t":"agents.begin"}',
      '{"t":"agent","id":"a1","name":"Fix login screen","engine":"claude","model":"","effort":"","machineId":"","machine":""}',
      '{"t":"agent","id":"a2","name":"Device firmware voice","engine":"codex","model":"","effort":"","machineId":"","machine":""}',
      '{"t":"agent","id":"h3","name":"Pane agent","engine":"claude","model":"","effort":"","machineId":"","machine":""}',
      '{"t":"agents.end","total":3,"tab":"t1"}',
    ]
    const drawer = (...rows: string[]) => `{"t":"notif.replace","items":[${rows.join(',')}]}`
    const ROW = {
      card: '{"agentId":"a1","name":"Fix login screen","machine":"Mac","summary":"Waiting · Merge it?","question":true}',
      wait: '{"agentId":"a2","name":"Device firmware voice","machine":"Mac","summary":"Run the tests? · answer in Ghostty","question":true}',
      pane: '{"agentId":"h3","name":"Pane agent","machine":"Mac","summary":"Which scope?","question":true}',
      a1News: '{"agentId":"a1","name":"Fix login screen","machine":"Mac","summary":"Merged the branch.","question":false}',
      h3News: '{"agentId":"h3","name":"Pane agent","machine":"Mac","summary":"Read the whole of the repo.","question":false}',
    }
    const ASK = {
      card: '{"t":"question","agentId":"a1","name":"Fix login screen","machine":"Mac","id":"shown:0a1b2c3d","questions":[{"key":"","q":"Waiting · Merge it?","options":[]}]}',
      wait: '{"t":"question","agentId":"a2","name":"Device firmware voice","machine":"Mac","id":"shown:w2","questions":[{"key":"","q":"Run the tests? · answer in Ghostty","options":[]}]}',
      pane: '{"t":"question","agentId":"h3","name":"Pane agent","machine":"Mac","id":"req-1","questions":[{"key":"","q":"Which scope?","options":[]}]}',
    }
    const CLOSE = {
      card: '{"t":"question.close","agentId":"a1","id":"shown:0a1b2c3d"}',
      wait: '{"t":"question.close","agentId":"a2","id":"shown:w2"}',
      pane: '{"t":"question.close","agentId":"h3","id":"req-1"}',
    }
    const PING = '{"t":"ping"}'
    const STARTED = '{"t":"turn.started","agentId":"a1","text":"Working"}'
    const SUMMARY = '{"t":"summary","agentId":"a1","name":"Fix login screen","engine":"claude","machine":"Mac","recap":"Merged the branch.","text":"Merged the branch.","tier":"silent","silent":true}'

    /** A round dial that does not say needs, before the devices restart and after. */
    const OLD_ROUND = [
      [
        welcome('voice.draft', 'agents.refresh', 'question.tier', 'settings'), ...LISTS, drawer(),
        drawer(ROW.card), ASK.card, PING,
        drawer(ROW.wait, ROW.card), ASK.wait, ASK.pane,
        STARTED, SUMMARY, drawer(ROW.pane, ROW.wait, ROW.card),
        CLOSE.wait, CLOSE.pane, drawer(ROW.card, ROW.h3News),
      ],
      [
        welcome('voice.draft', 'agents.refresh', 'question.tier', 'settings'), ...LISTS, drawer(ROW.card, ROW.h3News),
        ...LISTS, drawer(ROW.card, ROW.h3News),
        CLOSE.card, drawer(ROW.a1News, ROW.h3News), PING,
      ],
    ]
    /** A Pro: the round dial's, with its card given back after the turn starts, and a resync. Its welcome names `ask`
     *  since #5643, a name an older Pro reads as nothing. */
    const OLD_PRO = [
      [
        welcome('voice.draft', 'agents.refresh', 'resync', 'ask', 'question.tier', 'settings'), ...LISTS, drawer(),
        drawer(ROW.card), ASK.card, PING,
        drawer(ROW.wait, ROW.card), ASK.wait, ASK.pane,
        STARTED, drawer(ROW.pane, ROW.wait, ROW.card), SUMMARY, drawer(ROW.pane, ROW.wait, ROW.card),
        CLOSE.wait, CLOSE.pane, drawer(ROW.card, ROW.h3News),
      ],
      [
        welcome('voice.draft', 'agents.refresh', 'resync', 'ask', 'question.tier', 'settings'), ...LISTS, drawer(ROW.card, ROW.h3News),
        ...LISTS, drawer(ROW.card, ROW.h3News),
        ...LISTS, drawer(ROW.card, ROW.h3News),
        CLOSE.card, drawer(ROW.a1News, ROW.h3News), PING,
      ],
    ].map((port) => port.map((frame, seq) => `${frame.slice(0, -1)},"seq":${seq}}`))

    const needs = (...items: string[]) => `{"t":"needs","total":${items.length},"items":[${items.join(',')}]}`
    const ITEM = {
      card: (ageS: number, marks = '') => `{"id":"0a1b2c3d","agentId":"a1","name":"Fix login screen","machine":"Mac","engine":"claude","text":"Waiting · Merge it?","ageS":${ageS},"kind":"card","act":"","where":"Orca"${marks}}`,
      wait: (ageS: number, marks = '') => `{"id":"w0000001","agentId":"a2","name":"Device firmware voice","machine":"Mac","engine":"codex","text":"Run the tests?","ageS":${ageS},"kind":"wait","act":"","where":"Ghostty"${marks}}`,
      pane: (ageS: number, marks = '') => `{"id":"q0000001","agentId":"h3","name":"Pane agent","machine":"Mac","engine":"claude","text":"Which scope?","ageS":${ageS},"kind":"pane","act":"","where":"Harness"${marks}}`,
    }
    const NEW = ',"ring":true,"take":true'
    const TAKE = ',"take":true'
    /** A round dial that says needs: no question and no drawer row of a card or a wait, the pane question once, the rows. */
    const NEW_ROUND = [
      [
        welcome('voice.draft', 'agents.refresh', 'question.tier', 'needs', 'needsText', 'settings'), ...LISTS, drawer(), needs(),
        drawer(), PING, needs(ITEM.card(1, NEW)),
        drawer(), ASK.pane, needs(ITEM.pane(1, NEW), ITEM.wait(1, NEW), ITEM.card(2, TAKE)),
        STARTED, SUMMARY, drawer(ROW.pane, ROW.a1News),
        CLOSE.wait, CLOSE.pane, drawer(ROW.a1News, ROW.h3News), needs(ITEM.card(4, TAKE)),
      ],
      [
        welcome('voice.draft', 'agents.refresh', 'question.tier', 'needs', 'needsText', 'settings'), ...LISTS, drawer(ROW.a1News, ROW.h3News), needs(ITEM.card(0)),
        ...LISTS, drawer(ROW.a1News, ROW.h3News), needs(ITEM.card(0)),
        CLOSE.card, drawer(ROW.a1News, ROW.h3News), PING, needs(),
      ],
    ]
    /** A Pro that says needs: the new round dial's rows, with its drawer after the turn starts, and at its resync the rows
     *  again, unchanged. */
    const NEW_PRO = [
      [
        welcome('voice.draft', 'agents.refresh', 'resync', 'ask', 'question.tier', 'needs', 'needsText', 'settings'), ...LISTS, drawer(), needs(),
        drawer(), PING, needs(ITEM.card(1, NEW)),
        drawer(), ASK.pane, needs(ITEM.pane(1, NEW), ITEM.wait(1, NEW), ITEM.card(2, TAKE)),
        STARTED, drawer(ROW.pane), SUMMARY, drawer(ROW.pane, ROW.a1News),
        CLOSE.wait, CLOSE.pane, drawer(ROW.a1News, ROW.h3News), needs(ITEM.card(4, TAKE)),
      ],
      [
        welcome('voice.draft', 'agents.refresh', 'resync', 'ask', 'question.tier', 'needs', 'needsText', 'settings'), ...LISTS, drawer(ROW.a1News, ROW.h3News), needs(ITEM.card(0)),
        ...LISTS, drawer(ROW.a1News, ROW.h3News), needs(ITEM.card(0)),
        ...LISTS, drawer(ROW.a1News, ROW.h3News), needs(ITEM.card(0)),
        CLOSE.card, drawer(ROW.a1News, ROW.h3News), PING, needs(),
      ],
    ].map((port) => port.map((frame, seq) => `${frame.slice(0, -1)},"seq":${seq}}`))

    /** Every frame, its JSON as it was written: the seq a Pro's carry among it. */
    function wire({ frames }: LoopbackPort): string[] {
      const out: string[] = []
      const decoder = new CableDecoder()
      for (const bytes of frames) decoder.feed(Buffer.from(bytes), ({ payload }) => { out.push(Buffer.from(payload).toString('utf8')) })
      return out
    }

    /** A dial's day, told as the devices tell every dial: a card, a wait and a pane question come, a turn starts and ends,
     *  the window's list changes, the wait and the pane question close, the devices restart with the card restored, the
     *  dial asks for its lists, a Pro for a resync, and the card closes. Each frame of its port before the restart, and of
     *  the one after. */
    async function day(says: Record<string, unknown>, over: Partial<CableHost> = {}): Promise<string[][]> {
      const { host, state } = desk(over)
      const drawn = (session: CableSession) => session.replaceNotifications(host.listUnread({ needs: 'needs' in says && !!host.needRows }))
      const { session, port } = await greeted(host, says)
      state.asked = [unread('a1', notice[0].q)]
      state.rows = [needRow()]
      await drawn(session)
      await session.question('a1', CARD, notice)
      await tick()
      state.asked = [unread('a2', prompt[0].q), ...state.asked]
      state.rows = [...state.rows, waitRow(), paneRow()]
      await drawn(session)
      await session.question('a2', WAIT, prompt)
      await session.question('h3', 'req-1', pane)
      await tick()
      await session.turnStarted('a1', 'Working')
      await session.summary('a1', 'Merged the branch.', 'Merged the branch.', 'silent')
      state.news = [unread('a1', 'Merged the branch.', false), unread('h3', 'Read the whole of the repo.', false)]
      await drawn(session)
      await tick()
      await session.questionClose('a2', WAIT)
      await session.questionClose('h3', 'req-1')
      state.asked = state.asked.slice(1)
      state.rows = state.rows.slice(0, 1)
      await drawn(session)
      await tick()
      await session.stop()
      const back = await connect(host)
      onTestFinished(() => back.session.stop())
      state.rows = [needRow({ newAt: undefined })]
      host.onDialAttached = () => { void back.session.hold('a1', CARD, notice) }
      back.port.say(says)
      await settled()
      back.port.say({ t: 'agents.list' })
      await settled()
      if (says.board === 'pro') back.port.say({ t: 'resync' })
      await settled()
      state.asked = state.rows = []
      await back.session.questionClose('a1', CARD)
      await drawn(back.session)
      await tick()
      return [wire(port), wire(back.port)]
    }

    it.each<[string, Record<string, unknown>, Partial<CableHost>, string[][]]>([
      ['an old round dial on an old host', ROUND, { needRows: undefined }, OLD_ROUND],
      ['an old round dial on a new host', ROUND, {}, OLD_ROUND],
      ['a Pro on an old host', POD, { needRows: undefined }, OLD_PRO],
      ['a Pro on a new host', POD, {}, OLD_PRO],
      ['a new round dial on an old host', NEEDS, { needRows: undefined }, OLD_ROUND],
    ])('%s is sent what it was sent before', async (_, says, over, frames) => {
      expect(await day(says, over)).toEqual(frames)
    })

    it('a new round dial on a new host is sent the rows, and the questions and drawer without them', async () => {
      expect(await day(NEEDS)).toEqual(NEW_ROUND)
    })

    it('a Pro with needs on a new host is sent the rows, and at its resync the rows again', async () => {
      expect(await day({ ...POD, needs: 'v1' })).toEqual(NEW_PRO)
    })

    // The rows go in the push chain's turn. A dial that has none must not wait there for the questions of its greeting.
    it("an old dial's greeting waits for no push between its drawer and its questions", async () => {
      let land!: () => void
      const saved = new Promise<void>((resolve) => { land = resolve })
      let reads = 0
      const { host, state } = desk({
        // The three agents' restores, then the drawer's own read of what its news row says.
        recentSummaries: async () => {
          if (++reads > THREE.length) await saved
          return []
        },
      })
      state.news = [unread('a1', 'Done.', false)]
      const c = await connect(host)
      onTestFinished(() => c.session.stop())
      host.onDialAttached = () => { void c.session.question('h3', 'req-1', pane) }
      c.port.say(ROUND)
      await settled()
      expect(reads).toBe(4)
      const { pushed, release } = heldPush(c.session, host)
      land()
      await settled()
      expect(only(c.port, 'notif.replace', 'question')).toEqual(['notif.replace', 'question'])
      release()
      await pushed
    })
  })
})

describe('the machine list with no window', () => {
  type Snapshot = Awaited<ReturnType<NonNullable<CableHost['listAgentSnapshot']>>>
  const MACHINE: CableAgent[] = [
    { id: 'o1', name: 'scratch', engine: 'claude', machineId: 'mac-local', machine: 'MacBook Pro', host: 'ghostty', caps: 's' },
    { id: 'h1', name: 'api', engine: 'claude', machineId: 'mac-local', machine: 'MacBook Pro', host: 'harness', caps: 'sva' },
  ]
  const WINDOW: Snapshot = { agents: AGENTS, tab: 't1', total: 2 }
  const machine = (agents: CableAgent[] = MACHINE): Snapshot => ({ agents, tab: '', total: 5, view: 'machine' })

  async function greeted(snapshot: () => Snapshot) {
    const c = await connect(makeHost({ listAgentSnapshot: async () => snapshot() }))
    c.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(c.port.types()).toContain('notif.replace'))
    return c
  }
  const LIST = new Set(['agents.begin', 'agent', 'agents.end'])
  const listFrames = (port: LoopbackPort) => port.sent.filter((m) => LIST.has(m.t as string))
  const ends = (port: LoopbackPort) => port.sent.filter((m) => m.t === 'agents.end')

  it('no window and a registry: sends the selected rows with host, caps and agents.end.view machine', async () => {
    const { session, port } = await greeted(() => machine())
    try {
      expect(listFrames(port)).toEqual([
        { t: 'agents.begin' },
        { t: 'agent', id: 'o1', name: 'scratch', engine: 'claude', model: '', effort: '', machineId: 'mac-local', machine: 'MacBook Pro', host: 'ghostty', caps: 's' },
        { t: 'agent', id: 'h1', name: 'api', engine: 'claude', model: '', effort: '', machineId: 'mac-local', machine: 'MacBook Pro', host: 'harness', caps: 'sva' },
        { t: 'agents.end', total: 5, tab: '', view: 'machine' },
      ])
    } finally { await session.stop() }
  })

  it('an agent the dial may do nothing with is sent caps \'\', which an absent field would read as everything', async () => {
    const { session, port } = await greeted(() => machine([{ ...MACHINE[0], caps: '' }]))
    try {
      expect(port.sent.filter((m) => m.t === 'agent')).toEqual([
        { t: 'agent', id: 'o1', name: 'scratch', engine: 'claude', model: '', effort: '', machineId: 'mac-local', machine: 'MacBook Pro', host: 'ghostty', caps: '' },
      ])
    } finally { await session.stop() }
  })

  it('no window and no registry: sends [] as today', async () => {
    const { session, port } = await greeted(() => ({ agents: [], tab: '', total: 2 }))
    try {
      expect(listFrames(port)).toEqual([{ t: 'agents.begin' }, { t: 'agents.end', total: 2, tab: '' }])
    } finally { await session.stop() }
  })

  it('with a window: identical frames to today', async () => {
    // Recorded before the machine list existed: a window's frames carry no host, caps or view.
    const { session, port } = await greeted(() => WINDOW)
    try {
      expect(listFrames(port)).toEqual([
        { t: 'agents.begin' },
        { t: 'agent', id: 'a1', name: 'Fix login screen', engine: 'claude', model: '', effort: '', machineId: '', machine: '' },
        { t: 'agent', id: 'a2', name: 'Device firmware voice', engine: 'codex', model: '', effort: '', machineId: '', machine: '' },
        { t: 'agents.end', total: 2, tab: 't1' },
      ])
    } finally { await session.stop() }
  })

  it('agentsKey changes when caps change', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let rows = MACHINE
    const { session, port } = await greeted(() => machine(rows))
    try {
      port.sent.length = 0
      vi.advanceTimersByTime(1_100)
      rows = [{ ...MACHINE[0], caps: 'sv' }, MACHINE[1]]
      await session.syncAgents()
      expect(port.sent.filter((m) => m.t === 'agent').map((m) => m.caps)).toEqual(['sv', 'sva'])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('window flip coalesces the machine list to one push per second', async () => {
    // The app opening and closing quickly: each flip is a `swarms` announcement and a sync of its own.
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let open = true
    const { session, port } = await greeted(() => open ? WINDOW : machine())
    try {
      vi.advanceTimersByTime(2_000)
      port.sent.length = 0
      for (let flip = 0; flip < 10; flip++) {
        open = !open
        vi.advanceTimersByTime(90)
        await session.syncAgents()
      }
      // The first close, then the next opening at once; every machine list after it waits out the second, and the
      // window ended open, as the dial was told.
      expect(ends(port)).toEqual([{ t: 'agents.end', total: 5, tab: '', view: 'machine' }, { t: 'agents.end', total: 2, tab: 't1' }])
      vi.advanceTimersByTime(1_000)
      await session.syncAgents()
      await session.syncAgents()
      expect(ends(port)).toHaveLength(2)
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('the switch into a window goes at once, within the second', async () => {
    // A window's list must reach the dial before the focus that follows it, as before the machine list.
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let open = false
    const { session, port } = await greeted(() => open ? WINDOW : machine())
    try {
      port.sent.length = 0
      open = true
      vi.advanceTimersByTime(100)
      await session.syncAgents()
      expect(ends(port)).toEqual([{ t: 'agents.end', total: 2, tab: 't1' }])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('the push spacing is a second, whatever the wall clock does', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let rows = MACHINE
    const { session, port } = await greeted(() => machine(rows))
    try {
      port.sent.length = 0
      // The clock is set back an hour (a time sync): a second after the last push, the next still goes.
      vi.setSystemTime(Date.now() - 3_600_000)
      vi.advanceTimersByTime(1_100)
      rows = [MACHINE[1]]
      await session.syncAgents()
      expect(ends(port)).toEqual([{ t: 'agents.end', total: 5, tab: '', view: 'machine' }])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('hello still pushes at once', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let rows = MACHINE
    const { session, port } = await greeted(() => machine(rows))
    try {
      port.sent.length = 0
      rows = [MACHINE[1]]
      await session.syncAgents()
      expect(ends(port)).toEqual([])                 // paced: the last push was this instant
      port.say({ t: 'hello', product: 'harness', mac: 'cc:dd' })
      await vi.waitFor(() => expect(ends(port)).toHaveLength(1))
      expect(port.sent.filter((m) => m.t === 'agent').map((m) => m.id)).toEqual(['h1'])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a registry change reaches the dial by the next tick', async () => {
    // The session's 1 s tick reads the list again, so a source's change needs no push of its own: that is the
    // spec's "coalesced for 1 s", with the gap between pushes held by the pacing above.
    let agents: HostAgent[] = []
    const observed: HostSource = {
      id: 'observed',
      list: () => agents,
      capabilities: () => ({ status: true, voice: false, focus: false, answer: false }),
    }
    const host = new DaemonCableHost({
      sessions: () => [], displayName: () => '', machineName: () => 'this-mac', machineId: () => 'mac-local', computerId: () => 'abc',
      sendTurn: vi.fn(), stopTurn: vi.fn(), answer: vi.fn(), recent: () => [], recentAsks: () => [], log: vi.fn(),
    })
    host.setRegistry(new HostRegistry([host.harness, observed]))
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(ends(port)).toEqual([{ t: 'agents.end', total: 0, tab: '', view: 'machine' }]))
      agents = [{ id: 'o1', engine: 'claude', sessionId: 's1', name: 'scratch', host: 'ghostty', app: 'ghostty', state: 'working', lastActivityAt: 1, unseenDone: false }]
      await vi.waitFor(() => expect(ends(port)).toHaveLength(2), NEXT_TICKS)
      expect(port.sent.filter((m) => m.t === 'agent')).toEqual([
        { t: 'agent', id: 'o1', name: 'scratch', engine: 'claude', model: '', effort: '', machineId: 'mac-local', machine: 'this-mac', host: 'ghostty', caps: 's' },
      ])
    } finally { await session.stop() }
  })
})

describe("a Pro's swipes over the real host (docs/plans/2026-11-30-pro-app-swipe-design.md)", () => {
  const agent = (id: string, app: string, over: Partial<HostAgent> = {}): HostAgent => ({
    id, engine: 'claude', name: id, host: app, app, state: 'idle', lastActivityAt: 0, unseenDone: false, ...over,
  })

  /** A Pro greeted on the real host, filter and session over the source `make` gives, with `before` settled in front at
   *  the greeting. `host.front` alone is a report; `front` is the report and the app staying in front. A bring's window
   *  stays open until a report or `after(DIAL_BRINGS_MS)`. `says`: the greeting of a dial that is no Pro. */
  async function pro(make: (host: () => DaemonCableHost) => HostSource, before: string, says: Record<string, string> = PRO) {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    onTestFinished(() => { vi.useRealTimers() })
    let timers: Array<{ ms: number; run: () => void }> = []
    let session: CableSession | undefined
    const switched = vi.fn()
    const openEnded = vi.fn()
    const tapped = vi.fn()
    const appPickBrought = vi.fn()
    const host: DaemonCableHost = new DaemonCableHost({
      sessions: () => [], displayName: () => '', machineName: () => 'this-mac', machineId: () => 'mac-local', computerId: () => 'abc',
      sendTurn: vi.fn(), stopTurn: vi.fn(), answer: vi.fn(), recent: () => [], recentAsks: () => [], log: vi.fn(),
      openEnded, tapped, appPickBrought,
      appRandom: () => 0,
      appTimer: (ms, run) => {
        const timer = { ms, run }
        timers.push(timer)
        return () => { timers = timers.filter((t) => t !== timer) }
      },
      // As devices.ts tells its dials.
      appSwitched: (cause) => {
        switched(cause)
        queueMicrotask(() => { void session?.syncAgents() })
      },
    })
    host.setRegistry(new HostRegistry([host.harness, make(() => host)]))
    /** The last timer of that length still waiting runs out; none waiting, nothing does. */
    const after = (ms: number) => {
      const timer = timers.filter((t) => t.ms === ms).at(-1)
      timers = timers.filter((t) => t !== timer)
      timer?.run()
    }
    const front = (app: string) => { host.front(app); after(FRONT_SETTLE_MS) }
    front(before)
    const c = await connect(host)
    session = c.session
    onTestFinished(() => c.session.stop())
    const { port } = c
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', ...says })
    await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
    /** A push gap later, whatever changed has gone. */
    const pushed = async (ms = 1_100) => {
      vi.advanceTimersByTime(ms)
      await c.session.syncAgents()
    }
    await pushed()
    switched.mockClear()
    /** The Pro says `msg`, and once `meanwhile` is done the open it made has ended and what its end sends has gone. */
    const opening = async (msg: Record<string, unknown>, ended: Mock, meanwhile?: () => Promise<void>) => {
      const calls = ended.mock.calls.length
      const mark = port.sent.length
      port.say(msg)
      await meanwhile?.()
      await vi.waitFor(() => expect(ended).toHaveBeenCalledTimes(calls + 1))
      await settle()
      return mark
    }
    return {
      host, session: c.session, port, switched, after, front, pushed, tapped, openEnded,
      pick: (app: string, meanwhile?: () => Promise<void>) => opening({ t: 'app.pick', app }, appPickBrought, meanwhile),
      swipe: (agentId: string, meanwhile?: () => Promise<void>) => opening({ t: 'agent.open', agentId }, openEnded, meanwhile),
      shown: async () => (await host.listAgentSnapshot({ apps: true })).apps?.shown,
      /** The page each `apps` frame from `from` on says. */
      pages: (from: number) => port.sent.slice(from).filter((m) => m.t === 'apps').map((m) => m.shown),
      /** Each whole list from `from` on, as its rows' hosts by id. */
      lists: (from: number) => {
        const out: Array<Record<string, unknown>> = []
        let rows: Record<string, unknown> = {}
        for (const m of port.sent.slice(from)) {
          if (m.t === 'agents.begin') rows = {}
          else if (m.t === 'agent') rows[m.id as string] = m.host
          else if (m.t === 'agents.end') out.push(rows)
        }
        return out
      },
      focuses: (from: number) => port.sent.slice(from).filter((m) => m.t === 'focus').map((m) => m.agentId),
    }
  }

  describe('over a plain source', () => {
    const inTmux = (id: string, app: string) => agent(id, app, { nest: 'tmux', host: 'tmux' })
    /** t1's client is in iTerm2, t2's in Ghostty, and d1 has none; g1 leads Ghostty's page, so the greeting lands the
     *  record on none of tmux's and a pick of tmux brings its first, t1. */
    const tmuxAgents = () => [inTmux('t1', 'iterm'), agent('g1', 'ghostty'), inTmux('t2', 'ghostty'), inTmux('d1', 'terminal'),
      agent('i1', 'iterm'), agent('i2', 'iterm')]

    /** One in `unopened` does not come forward. As open.ts: an agent with no app known brings none. */
    async function plain(start: HostAgent[] = tmuxAgents(), unopened: string[] = []) {
      let agents = start
      const world = await pro((host) => ({
        id: 'observed',
        list: () => agents,
        capabilities: () => ({ status: true, voice: false, focus: true, answer: false }),
        focus: async ({ id, app }) => {
          if (app !== 'terminal') host().dialBrings(app)
          return !unopened.includes(id)
        },
      }), 'ghostty')
      const change = (id: string, over: Partial<HostAgent>) => { agents = agents.map((a) => a.id === id ? { ...a, ...over } : a) }
      return { ...world, change }
    }

    it("the sequence of 10:13: tmux picked, then swiped, keeps tmux's page", async () => {
      const { pick, swipe, front, pushed, pages, lists, shown } = await plain()
      const mark = await pick('tmux')
      front('iterm')
      await pushed()
      for (const [id, app] of [['t2', 'ghostty'], ['t1', 'iterm']]) {
        await swipe(id)
        front(app)
        await pushed()
      }
      expect([...new Set(pages(mark))]).toEqual(['tmux'])
      expect(lists(mark)).toEqual([{ t1: 'tmux', t2: 'tmux', d1: 'tmux' }])
      expect(await shown()).toBe('tmux')
    })

    it("herdr's page of five, three in Herdr and two in iTerm2, walked by agent.open: one apps and one list at the pick and none after", async () => {
      const apps: Array<[string, string]> = [['h1', 'herdr'], ['n1', 'iterm'], ['h2', 'herdr'], ['n2', 'iterm'], ['h3', 'herdr']]
      const five = apps.map(([id, app]) => agent(id, app, app === 'herdr' ? {} : { nest: 'herdr', host: 'herdr' }))
      const { pick, swipe, front, pushed, pages, lists, shown } = await plain([agent('g1', 'ghostty'), ...five])
      const mark = await pick('herdr')
      front('herdr')
      await pushed()
      for (const [id, app] of [...apps.slice(1), apps[0]]) {
        await swipe(id)
        front(app)
        await pushed()
      }
      expect(pages(mark)).toEqual(['herdr'])
      expect(lists(mark)).toEqual([{ h1: 'herdr', n1: 'herdr', h2: 'herdr', n2: 'herdr', h3: 'herdr' }])
      expect(await shown()).toBe('herdr')
    })

    it('back from a detached agent onto one with a terminal app', async () => {
      const { pick, swipe, front, pushed, shown } = await plain(tmuxAgents(), ['d1'])
      await pick('tmux')
      front('iterm')
      await pushed()
      await swipe('d1')
      await swipe('t1')
      await pushed()
      expect(await shown()).toBe('tmux')
    })

    it("a detached agent's failed open is the record", async () => {
      const { pick, swipe, front, pushed, change, lists, focuses } = await plain(tmuxAgents(), ['d1'])
      await pick('tmux')
      front('iterm')
      await pushed()
      await swipe('t1')
      const mark = await swipe('d1')
      change('d1', { name: 'renamed' })
      await pushed(5_000)
      expect(lists(mark).length).toBeGreaterThan(0)
      expect([...new Set(focuses(mark))]).toEqual(['d1'])
    })

    it("two swipes, both apps brought before either came forward, keep tmux's page", async () => {
      const { host, pick, swipe, front, pushed, pages, shown } = await plain([...tmuxAgents(), inTmux('t3', 'vscode')])
      const mark = await pick('tmux')
      front('iterm')
      await pushed()
      await swipe('t2')
      await swipe('t3')
      host.front('ghostty')
      front('vscode')
      await pushed()
      expect(await shown()).toBe('tmux')
      expect(pages(mark)).toEqual(['tmux'])
      front('ghostty')
      expect(await shown()).toBe('ghostty')
    })

    describe.each([['two', ['t4', 't1']], ['three', ['t4', 't1', 't4']]])("%s swipes within iTerm2, then the person's switch", (_count, ids) => {
      /** iTerm2 is in front already, so no swipe's bring is reported. */
      async function swiped() {
        const world = await plain([...tmuxAgents(), inTmux('t3', 'vscode'), inTmux('t4', 'iterm')])
        await world.pick('tmux')
        world.front('iterm')
        await world.pushed()
        for (const id of ids) await world.swipe(id)
        expect(await world.shown()).toBe('tmux')
        return world
      }

      it("after the bring's window: it turns the page", async () => {
        const { after, front, shown } = await swiped()
        after(DIAL_BRINGS_MS)
        front('ghostty')
        expect(await shown()).toBe('ghostty')
      })

      it('inside it: the first report keeps the page and the next turns it', async () => {
        const { front, shown } = await swiped()
        front('vscode')
        expect(await shown()).toBe('tmux')
        front('ghostty')
        expect(await shown()).toBe('ghostty')
      })
    })

    it('another app settling in front after the terminal app closed turns the page', async () => {
      const { pick, front, pushed, change, shown } = await plain()
      await pick('tmux')
      front('iterm')
      change('t1', { app: 'terminal' })
      await pushed()
      expect(await shown()).toBe('tmux')
      front('ghostty')
      expect(await shown()).toBe('ghostty')
    })

    // What the host's scroll reads: none after the pick skipped the first scroll until the first swipe.
    it("a pick of tmux has the host show tmux's first row, t1", async () => {
      const { host, pick } = await plain()
      expect(host.shownAgentId()).toBe('g1')
      await pick('tmux')
      expect(host.shownAgentId()).toBe('t1')
    })

    /** g1 and g2 in Ghostty, and `more`, each in a pane its source shows. The clock is faked after the greeting, so it
     *  holds only what a swipe starts, and vi.waitFor (which moves a fake clock) is not used while a rest is pending. */
    async function paned(more: HostAgent[] = []) {
      const focus = vi.fn(async (_agent: HostAgent, _latest: () => boolean): Promise<boolean | 'superseded'> => true)
      const showPane = vi.fn(async (_agent: HostAgent) => 'ok' as const)
      const world = await pro(() => ({
        id: 'observed',
        list: () => [agent('g1', 'ghostty'), agent('g2', 'ghostty'), ...more],
        capabilities: () => ({ status: true, voice: false, focus: true, answer: false }),
        focus, hasPane: () => true, showPane,
      }), 'ghostty')
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
      return { ...world, focus, showPane }
    }

    // Diego's Pro eval PR4, 2026-12-07: a Pro swipe between Orca tabs raised Orca, where the round dial's leaves it behind.
    it("a Pro's swipe onto another app's agent shows its pane at the rest and never brings the app; it is no tap", async () => {
      const { port, session, tapped, openEnded, focus, showPane } = await paned()
      port.say({ t: 'agent.open', agentId: 'g2', reason: 'swipe' })
      expect(session.focusRecorded()).toBe('g2')
      await vi.advanceTimersByTimeAsync(SWIPE_REST_MS - 1)
      expect(showPane).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(showPane.mock.calls.map(([a]) => a.id)).toEqual(['g2'])
      await vi.advanceTimersByTimeAsync(SWIPE_REST_MS)
      expect(showPane).toHaveBeenCalledTimes(1)
      expect(focus).not.toHaveBeenCalled()
      expect(session.focusRecorded()).toBe('g2')
      expect(tapped).not.toHaveBeenCalled()
      expect(openEnded).not.toHaveBeenCalled()
    })

    it("a Pro's second swipe within the rest supersedes the first: only the last agent's pane is shown", async () => {
      const { port, session, focus, showPane } = await paned()
      port.say({ t: 'agent.open', agentId: 'g2', reason: 'swipe' })
      await vi.advanceTimersByTimeAsync(100)
      port.say({ t: 'agent.open', agentId: 'g1', reason: 'swipe' })
      await vi.advanceTimersByTimeAsync(SWIPE_REST_MS)
      expect(showPane.mock.calls.map(([a]) => a.id)).toEqual(['g1'])
      expect(focus).not.toHaveBeenCalled()
      expect(session.focusRecorded()).toBe('g1')
    })

    // PM 2026-12-07: a tap opening slowly brought its app forward after the person swiped to another app's agent.
    it("a Pro's swipe onto another app's agent supersedes a tap still opening: nothing brought, no toast, the pane shown", async () => {
      const { port, session, tapped, openEnded, focus, showPane } = await paned()
      let land!: () => void
      const landed = new Promise<void>((resolve) => { land = resolve })
      const latests: Array<() => boolean> = []
      focus.mockImplementationOnce(async (_agent, latest) => { latests.push(latest); await landed; return latest() ? true : 'superseded' })
      port.say({ t: 'agent.open', agentId: 'g1' })
      await vi.advanceTimersByTimeAsync(0)
      expect(latests.map((latest) => latest())).toEqual([true])
      port.say({ t: 'agent.open', agentId: 'g2', reason: 'swipe' })
      await vi.advanceTimersByTimeAsync(0)
      expect(latests.map((latest) => latest())).toEqual([false])
      land()
      await vi.advanceTimersByTimeAsync(SWIPE_REST_MS)
      expect(showPane.mock.calls.map(([a]) => a.id)).toEqual(['g2'])
      expect(focus).toHaveBeenCalledTimes(1)
      expect(session.focusRecorded()).toBe('g2')
      expect(port.sent.filter((m) => m.t === 'toast')).toEqual([])
      expect(tapped.mock.calls).toEqual([['g1', undefined]])
      expect(openEnded).not.toHaveBeenCalled()
    })

    // A list the Pro kept whole while the daemon's changed (one it heard torn, docs/plans/2026-11-30-pro-app-swipe-design.md
    // §6, or one still on its way) names an agent the ring last sent lacks. Read as a tap, a swipe onto it turned the page
    // to its app's and brought that app forward: PR4's raise again.
    it("a Pro's swipe onto another app's agent the last ring lacks rests too: no page turned, no app brought", async () => {
      const { port, session, switched, tapped, openEnded, focus, showPane } = await paned([agent('v1', 'vscode')])
      port.say({ t: 'agent.open', agentId: 'v1', reason: 'swipe' })
      await vi.advanceTimersByTimeAsync(SWIPE_REST_MS)
      expect(showPane.mock.calls.map(([a]) => a.id)).toEqual(['v1'])
      expect(focus).not.toHaveBeenCalled()
      expect(switched).not.toHaveBeenCalled()
      expect(session.focusRecorded()).toBe('v1')
      expect(tapped).not.toHaveBeenCalled()
      expect(openEnded).not.toHaveBeenCalled()
    })

    it("a Pro's open with no reason or an unknown one is a tap, and so is a swipe's reason with a row id", async () => {
      const focus = vi.fn(async () => true)
      const { port, tapped, openEnded } = await pro(() => ({
        id: 'observed',
        list: () => [agent('g1', 'ghostty'), agent('g2', 'ghostty')],
        capabilities: () => ({ status: true, voice: false, focus: true, answer: false }),
        focus,
      }), 'ghostty')
      port.say({ t: 'agent.open', agentId: 'g1' })
      await vi.waitFor(() => expect(openEnded).toHaveBeenCalledTimes(1))
      expect(tapped.mock.calls).toEqual([['g1', undefined]])

      // A newer firmware's reason this daemon does not know reads as a tap, the older frame's meaning.
      port.say({ t: 'agent.open', agentId: 'g2', reason: 'bogus' })
      await vi.waitFor(() => expect(openEnded).toHaveBeenCalledTimes(2))
      expect(tapped).toHaveBeenCalledTimes(2)

      // A row id kept with a swipe's reason is a tap on that row (plan decision 1).
      port.say({ t: 'agent.open', agentId: 'g1', reason: 'swipe', id: '0a1b2c3d' })
      await vi.waitFor(() => expect(openEnded).toHaveBeenCalledTimes(3))
      expect(tapped.mock.calls.at(-1)).toEqual(['g1', '0a1b2c3d'])
    })

    it("a Pro's pick of Orca lists the worktree on screen once Orca settles, as the round's (#4862)", async () => {
      const { host, port, front, pushed, lists } = await plain([agent('o1', 'orca'), agent('o2', 'orca'), agent('o3', 'orca'), agent('g1', 'ghostty')])
      host.setScope('orca', { inScope: (id) => id !== 'o2' })
      const mark = port.sent.length
      // Not `pick`: Orca's pick reports no bring.
      port.say({ t: 'app.pick', app: 'orca' })
      front('orca')
      await pushed()
      expect(lists(mark).at(-1)).toEqual({ o1: 'orca', o3: 'orca' })
      // Another worktree on screen: the next push lists it, no pick needed.
      host.setScope('orca', { inScope: (id) => id !== 'o1' })
      await pushed()
      expect(lists(mark).at(-1)).toEqual({ o2: 'orca', o3: 'orca' })
    })
  })

  describe("over the observed source and the person's tmux", () => {
    const A = observedAgentId('claude', 'sess-a')
    const B = observedAgentId('claude', 'sess-b')
    const C = observedAgentId('claude', 'sess-c')
    /** A's agent (100) and B's (101), each under its pane's shell and tmux's server (80), and A's client (4300) in Terminal. */
    const TABLE: PtyProcess[] = [
      { pid: 100, ppid: 90, tty: 'ttys010', executable: 'claude' }, { pid: 90, ppid: 80, tty: 'ttys010', executable: 'zsh' },
      { pid: 101, ppid: 91, tty: 'ttys011', executable: 'claude' }, { pid: 91, ppid: 80, tty: 'ttys011', executable: 'zsh' },
      { pid: 80, ppid: 1, executable: 'tmux' }, { pid: 4300, ppid: 4298, executable: 'tmux' },
      { pid: 4298, ppid: 1, executable: '/Users/u/Applications/Terminal.app/Contents/MacOS/Terminal' },
    ]
    const inPane = (pane: string) => ({ TMUX_PANE: pane, TERM_PROGRAM: 'tmux' })

    /** A in pane %3, its client in Terminal, and B in %4, with none; with `tab`, C in a tab of Terminal's. Terminal is
     *  settled in front at the greeting. Nothing is run: tmux's answers and each open's end are the test's. */
    async function observed(tab = false) {
      const tmux = { clients: '1794700050|4300|/dev/ttys004\n' }
      const opens: Array<(opened: boolean) => void> = []
      const now = () => Date.now()
      const log = () => {}
      const run = async (_file: string, args: string[]) => {
        const a = args.includes('%3')
        const stdout = args[0] === 'display-message' ? (a ? '90|work|\n' : '91|other|\n') : args[0] === 'list-clients' && a ? tmux.clients : ''
        return { code: 0, stdout }
      }
      const tmuxDeps = { run, tmux: async () => ({ state: 'present' as const }), processes: async () => TABLE, log, platform: 'darwin' as const }
      let src!: ObservedSource
      const hook = (event: 'session-start' | 'turn-start', sessionId: string, callerPid: number, hostHints: Record<string, string>) =>
        src.ingest({ engine: 'claude', sessionId, event, cwd: '/work/proj', callerPid, hostHints })
      const listed = (id: string) => src.list().find((a) => a.id === id)
      const world = await pro((host) => {
        src = new ObservedSource({
          now, log,
          platform: 'darwin',
          processes: async () => TABLE.map(({ pid, executable }) => ({ pid, ppid: 1, executable, args: executable })),
          alive: () => true,
          openSessions: { owners: async () => new Map(), ownersNow: async () => new Map(), owner: async () => null, busy: async () => true },
          sessionRows: { find: async () => new Map() },
          lastAnswer: async () => undefined,
          fileStamp: async () => null,
          excluded: [],
          outer: createTmuxOuter({
            ...tmuxDeps, now,
            tty: async (pid) => TABLE.find((p) => p.pid === pid)?.tty,
            roots: ['/Users/u/Applications/'],
            bundleId: async () => 'com.apple.Terminal',
          }),
          actions: {
            adapters: [createTmuxAdapter({ ...tmuxDeps, front: () => host().latestFront() })],
            modReady: () => false,
            modPolled: async () => false,
            toMod: async () => 'busy',
            canOpen: () => true,
            // As open.ts: only a known app is brought. Terminal, in front already, reports nothing.
            open: (_id, { bundle }) => {
              if (bundle) host().dialBrings()
              return new Promise((end) => { opens.push(end) })
            },
            codexQueue: { can: () => false, send: async () => ({ outcome: 'busy' }) },
            codexHomes: () => [],
            claudeHome: '/Users/u/.claude',
            claudePluginState: () => 'unknown',
            count: () => {},
          },
        })
        hook('session-start', 'sess-a', 100, inPane('%3'))
        hook('session-start', 'sess-b', 101, inPane('%4'))
        if (tab) hook('session-start', 'sess-c', 4301, { __CFBundleIdentifier: 'com.apple.Terminal' })
        return src
      }, 'terminal-app')
      await vi.waitFor(() => expect([listed(A), listed(B)]).toMatchObject([{ app: 'terminal-app', nest: 'tmux' }, { app: 'terminal', nest: 'tmux' }]))
      await world.pushed()
      world.switched.mockClear()
      return {
        ...world,
        /** The open under way ends so, once it was asked and `meanwhile` is done. */
        ends: (opened: boolean, meanwhile?: () => Promise<void>) => {
          const asked = opens.length
          return async () => {
            await vi.waitFor(() => expect(opens).toHaveLength(asked + 1))
            await meanwhile?.()
            opens[asked](opened)
          }
        },
        /** Terminal closed, and A's next turn looks its client up, past the answer the lookup holds. */
        clientGone: async () => {
          tmux.clients = ''
          vi.advanceTimersByTime(OUTER_EVERY_MS)
          hook('turn-start', 'sess-a', 100, inPane('%3'))
          await vi.waitFor(() => expect(listed(A)).toMatchObject({ app: 'terminal', nest: 'tmux' }))
        },
      }
    }

    /** tmux picked, and B, which has no client, swiped to: its open fails. */
    async function onTmux() {
      const world = await observed()
      const mark = await world.pick('tmux', world.ends(true))
      await world.pushed()
      await world.swipe(B, world.ends(false))
      await world.pushed()
      return { ...world, mark }
    }
    /** tmux's page and A's row on it never went, and the record is A, the agent swiped to. */
    async function kept({ mark, pushed, shown, pages, lists, session }: Awaited<ReturnType<typeof onTmux>>) {
      await pushed()
      expect(await shown()).toBe('tmux')
      expect([...new Set(pages(mark))]).toEqual(['tmux'])
      expect(lists(mark).filter((list) => !(A in list))).toEqual([])
      expect(lists(mark).at(-1)).toMatchObject({ [A]: 'tmux' })
      expect(session.focusRecorded()).toBe(A)
    }

    it('the lookup lands with no client before the swipe', async () => {
      const world = await onTmux()
      await world.clientGone()
      await world.pushed()
      await world.swipe(A, world.ends(false))
      await kept(world)
    })

    it('the lookup lands with no client during its open', async () => {
      const world = await onTmux()
      await world.swipe(A, world.ends(true, async () => {
        await world.clientGone()
        await world.pushed()
      }))
      await kept(world)
    })

    it('the lookup lands with no client after it', async () => {
      const world = await onTmux()
      await world.swipe(A, world.ends(true))
      await world.clientGone()
      await kept(world)
    })

    it("on Terminal's own page the lookup takes the row off: with another agent there the page stays", async () => {
      const { clientGone, pushed, shown, lists, switched, port } = await observed(true)
      expect(await shown()).toBe('terminal-app')
      const mark = port.sent.length
      await clientGone()
      await pushed()
      expect(await shown()).toBe('terminal-app')
      expect(lists(mark)).toEqual([{ [C]: 'terminal-app' }])
      expect(switched).not.toHaveBeenCalled()
    })

    it("on Terminal's own page the lookup takes the row off: with none left the page turns", async () => {
      const { clientGone, pushed, shown, lists, switched, port } = await observed()
      expect(await shown()).toBe('terminal-app')
      const mark = port.sent.length
      await clientGone()
      await pushed()
      expect(await shown()).toBe('tmux')
      expect(lists(mark)).toEqual([{ [A]: 'tmux', [B]: 'tmux' }])
      expect(switched.mock.calls).toEqual([['empty']])
    })
  })

  describe('a Pro and a round dial on one host, Orca picked: both list the worktree on screen (§5, O19, #4862)', () => {
    const WHOLE = ['o1', 'o2', 'o3']
    const SCOPED = ['o1', 'o3']

    /** A Pro and a round dial, with Ghostty settled in front and o2 in another worktree than the one on Orca's screen. */
    async function both() {
      vi.useFakeTimers({ toFake: ['Date', 'performance'] })
      onTestFinished(() => { vi.useRealTimers() })
      const settles: Array<() => void> = []
      const sessions: CableSession[] = []
      const host: DaemonCableHost = new DaemonCableHost({
        sessions: () => [], displayName: () => '', machineName: () => 'this-mac', machineId: () => 'mac-local', computerId: () => 'abc',
        sendTurn: vi.fn(), stopTurn: vi.fn(), answer: vi.fn(), recent: () => [], recentAsks: () => [], log: vi.fn(),
        appTimer: (_ms, run) => { settles.push(run); return () => {} },
        // As devices.ts tells its dials.
        appSwitched: () => queueMicrotask(() => { for (const session of sessions) void session.syncAgents() }),
      })
      const agents = [agent('o1', 'orca'), agent('g1', 'ghostty'), agent('o2', 'orca'), agent('o3', 'orca')]
      host.setRegistry(new HostRegistry([host.harness, {
        id: 'observed', list: () => agents, focus: async () => true,
        capabilities: () => ({ status: true, voice: false, focus: true, answer: false }),
      }]))
      const front = (app: string) => { host.front(app); settles.at(-1)!() }
      const scope = (...out: string[]) => host.setScope('orca', { inScope: (id) => !out.includes(id) })
      front('ghostty')
      scope('o2')
      const picks = vi.spyOn(host, 'pickApp')
      const plug = async (hello: Record<string, string>) => {
        const ports: LoopbackPort[] = []
        const session = new CableSession(host, tmpLog(), async (onData, onClosed) => {
          const next = new LoopbackPort(onData, onClosed)
          ports.push(next)
          return next
        })
        session.start()
        sessions.push(session)
        onTestFinished(() => session.stop())
        const port = () => ports.at(-1)!
        const greet = async (nth: number) => {
          await vi.waitFor(() => expect(ports).toHaveLength(nth), NEXT_TICKS)
          // The session takes the port it opened a step later, and a hello before that is forgotten.
          await settle()
          port().say({ t: 'hello', product: 'harness', ...hello })
          await vi.waitFor(() => expect(port().types()).toContain('notif.replace'))
        }
        await greet(1)
        const picked = async (msg: Record<string, unknown>) => {
          picks.mockClear()
          port().say(msg)
          await vi.waitFor(() => expect(picks).toHaveBeenCalled())
          await settle()
          return picks.mock.results[0].value
        }
        return {
          /** The whole list it holds, a push gap later. */
          ring: async () => {
            vi.advanceTimersByTime(1_100)
            await session.syncAgents()
            const { sent } = port()
            return sent.slice(sent.findLastIndex((m) => m.t === 'agents.begin')).filter((m) => m.t === 'agent').map((m) => m.id)
          },
          pick: (app: string) => picked({ t: 'app.pick', app }),
          tap: (agentId: string) => picked({ t: 'agent.open', agentId }),
          unplug: () => port().close('unplugged'),
        }
      }
      const pro = await plug({ mac: 'aa:bb', ...PRO })
      const round = await plug({ mac: 'cc:dd', appFilter: 'v1' })
      return { front, scope, pro, round, rings: async () => [await pro.ring(), await round.ring()] }
    }

    /** Orca picked on the Pro, and settled in front as the pick brings it. */
    async function picked() {
      const on = await both()
      expect(await on.pro.pick('orca')).toBe('switched')
      expect(await on.rings()).toEqual([WHOLE, WHOLE])
      on.front('orca')
      return on
    }

    it("picked on the Pro: the worktree's on both, through a worktree change", async () => {
      const { scope, rings } = await picked()
      expect(await rings()).toEqual([SCOPED, SCOPED])
      scope('o1')
      expect(await rings()).toEqual([['o2', 'o3'], ['o2', 'o3']])
    })

    it("the round dial's own pick of Orca after it changes neither", async () => {
      const { round, rings } = await picked()
      expect(await round.pick('orca')).toBe('same')
      expect(await rings()).toEqual([SCOPED, SCOPED])
    })

    it('picked on the round dial, then on the Pro', async () => {
      const { front, pro, round, rings } = await both()
      expect(await round.pick('orca')).toBe('switched')
      front('orca')
      expect(await rings()).toEqual([SCOPED, SCOPED])
      expect(await pro.pick('orca')).toBe('same')
      expect(await rings()).toEqual([SCOPED, SCOPED])
    })

    it("the round dial alone, the Pro unplugged after its pick: the worktree's", async () => {
      const { pro, round } = await picked()
      await pro.unplug()
      expect(await round.ring()).toEqual(SCOPED)
    })

    it("a notice's open on either sets nothing", async () => {
      const { front, pro, round, rings } = await both()
      expect(await round.tap('o1')).toBe('switched')
      front('orca')
      expect(await rings()).toEqual([SCOPED, SCOPED])
      expect(await pro.tap('o1')).toBe('same')
      expect(await rings()).toEqual([SCOPED, SCOPED])
    })
  })

  // CI, 2026-11-30 (e2e dialHostHerdrKitty): the row said herdr on both pages, so the list never went again under herdr's.
  it("a round dial's list goes again under herdr's page, which a herdr lookup turned it to", async () => {
    const A = observedAgentId('claude', 'sess-a')
    let place!: (found: { app: string; pid: number; nest: Nest }) => void
    let src!: ObservedSource
    const { port, pushed, pages } = await pro(() => {
      src = new ObservedSource({
        now: () => Date.now(),
        log: () => {},
        platform: 'linux',
        processes: async () => [{ pid: 100, ppid: 1, executable: 'claude', args: 'claude', generation: 'g' }],
        alive: () => true,
        openSessions: { owners: async () => new Map(), ownersNow: async () => new Map(), owner: async () => null, busy: async () => true },
        sessionRows: { find: async () => new Map() },
        lastAnswer: async () => undefined,
        fileStamp: async () => null,
        excluded: [],
        outer: () => new Promise((found) => { place = found }),
      })
      return src
    }, FRONT_NONE, { appFilter: 'v1' })
    const mark = port.sent.length
    // herdr's own TERM_PROGRAM names no app: the unknown one's page until its lookup lands.
    src.ingest({ engine: 'claude', sessionId: 'sess-a', event: 'session-start', cwd: '/work/proj', callerPid: 100,
      hostHints: { HERDR_PANE_ID: 'w1:p1', TERM_PROGRAM: 'herdr' } })
    expect(src.list()).toMatchObject([{ id: A, app: 'terminal', host: 'herdr', appPending: true }])
    await pushed()
    expect(ringOn(port.sent, 'terminal')?.map((m) => m.id)).toEqual([A])
    place({ app: 'kitty', pid: 4300, nest: 'herdr' })
    await vi.waitFor(() => expect(src.list()).toMatchObject([{ id: A, app: 'kitty', nest: 'herdr' }]))
    await pushed()
    expect(pages(mark)).toEqual(['terminal', 'herdr'])
    expect(ringOn(port.sent, 'herdr')?.map((m) => [m.id, m.host])).toEqual([[A, 'herdr']])
  })
})

const row = (id: string, host: string, caps = 's'): CableAgent =>
  ({ id, name: id, engine: 'claude', machineId: 'mac-local', machine: 'MacBook Pro', host, caps })
const NAMES: Record<string, string> = { ghostty: 'Ghostty', vscode: 'VS Code' }

/** A host with the cable host's app answers: Ghostty (3) shown, VS Code (2, one waiting); v1 can be brought forward.
 *  With a window, a dial that says appFilter holds the shown app's ring while `appView` is set, and the tab t1 (a1, a2)
 *  otherwise; any other dial holds the tab. `focus` is the window's. `tabApps`: the tab's answer to such a dial carries
 *  the other apps, as the cable host's does. `swarms`: the window's tabs, which the host answers on the tab. `working`:
 *  each app's agents mid-turn, which the host's rows always carry (`cards`); `list` is the rows without it, the frame a
 *  dial that does not say appCards gets. */
function appHost(over: Partial<CableHost> = {}) {
  const state = {
    shown: 'ghostty',
    window: false,
    appView: false,
    tabApps: false,
    focus: undefined as { machineId: string; agentId: string } | undefined,
    rings: { ghostty: [row('g1', 'ghostty'), row('g2', 'ghostty'), row('g3', 'ghostty')], vscode: [row('v1', 'vscode', 'sf'), row('v2', 'vscode')] } as Record<string, CableAgent[]>,
    waiting: { vscode: 1 } as Record<string, number>,
    working: {} as Record<string, number>,
    swarms: [{ id: 't1', name: 'Main', agents: 2, panes: 2 }] as CableSwarm[],
  }
  const asked: Array<{ apps?: boolean } | undefined> = []
  const all = () => Object.values(state.rings).flat()
  const onTab = (opts?: { apps?: boolean }) => state.window && !(opts?.apps && state.appView)
  const list = (): { shown: string; apps: Array<Omit<AppEntry, 'working'>> } => ({
    shown: state.shown,
    apps: Object.entries(state.rings).filter(([, r]) => r.length).map(([id, r]) => ({ id, name: NAMES[id], count: r.length, waiting: state.waiting[id] ?? 0 })),
  })
  const cards = (): AppList => {
    const { shown, apps } = list()
    return { shown, apps: apps.map((a) => ({ ...a, working: state.working[a.id] ?? 0 })) }
  }
  const pickApp = vi.fn((app: string, _cause?: 'pick' | 'notice'): AppPick => {
    if (state.window || !state.rings[app]?.length) return 'ignored'
    if (app === state.shown) return 'same'
    state.shown = app
    return 'switched'
  })
  const host = makeHost({
    listAgentSnapshot: async (opts) => {
      asked.push(opts)
      if (onTab(opts)) return { agents: AGENTS, tab: 't1', total: 2, ...(opts?.apps && state.tabApps ? { apps: { shown: 'harness', apps: cards().apps } } : {}) }
      if (!opts?.apps) return { agents: all(), tab: '', total: all().length, view: 'machine' as const }
      const rows = state.rings[state.shown] ?? []
      return { agents: rows, tab: '', total: rows.length, view: 'machine' as const, apps: cards() }
    },
    listSwarms: (opts) => onTab(opts) ? { selected: 't1', swarms: state.swarms, tiles: [] }
      : { selected: '', swarms: [], tiles: [] },
    activeSwarm: (opts) => onTab(opts) ? 't1' : '',
    appFocus: (opts) => state.window && !onTab(opts) ? undefined : state.focus,
    pickApp,
    appOf: (id, opts) => onTab(opts) ? undefined : Object.entries(state.rings).find(([, r]) => r.some((a) => a.id === id))?.[0],
    capsOf: (id) => all().find((a) => a.id === id)?.caps,
    hostOf: (id) => all().find((a) => a.id === id)?.host,
    markSeen: vi.fn(),
    openAgent: vi.fn(async () => ({ ok: false as const, line: { kind: 'not_opened' as const, app: 'harness' } })),
    ...over,
  })
  return { host, state, asked, pickApp, list, cards }
}

describe('a machine list lands a dial that holds no agent (docs/plans/2026-11-18-dial-chatgpt-pick-and-voice-design.md)', () => {
  type Snapshot = Awaited<ReturnType<NonNullable<CableHost['listAgentSnapshot']>>>
  const RING = [row('o1', 'ghostty'), row('h1', 'harness', 'svfa')]
  const OTHER = [row('x1', 'ghostty'), row('x2', 'ghostty')]
  const machine = (agents: CableAgent[]): Snapshot => ({ agents, tab: '', total: agents.length, view: 'machine' as const })
  const WINDOW: Snapshot = { agents: AGENTS, tab: 't1', total: 2 }
  const HELLO = { t: 'hello', product: 'harness', mac: 'aa:bb' }
  const focuses = (port: LoopbackPort) => port.sent.filter((m) => m.t === 'focus')

  /** Waited for to the drawer, the attach push's last frame: the list and any focus after it have been sent. */
  async function greet(port: LoopbackPort, hello: Record<string, unknown> = {}) {
    port.say({ ...HELLO, ...hello })
    await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
  }
  async function landed(snapshot: () => Snapshot, over: Partial<CableHost> = {}, hello: Record<string, unknown> = {}) {
    const c = await connect(makeHost({ dialShows: vi.fn(), listAgentSnapshot: async () => snapshot(), ...over }))
    await greet(c.port, hello)
    return c
  }
  /** A session that opens a new loopback each time its port is reopened, as a dial unplugged and plugged in again. */
  function replugging(snapshot: () => Snapshot | Promise<Snapshot>) {
    const ports: LoopbackPort[] = []
    const session = new CableSession(makeHost({ listAgentSnapshot: async () => snapshot() }), tmpLog(), async (onData, onClosed) => {
      const next = new LoopbackPort(onData, onClosed)
      ports.push(next)
      return next
    })
    session.start()
    return { session, ports }
  }

  it('the first machine list after an attach sends focus on its first agent, after the list, and brings nothing forward', async () => {
    const { session, port, host } = await landed(() => machine(RING))
    try {
      expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'o1' }])
      expect(port.types().indexOf('focus')).toBeGreaterThan(port.types().lastIndexOf('agents.end'))
      expect(host.focus).not.toHaveBeenCalled()
      expect((host.dialShows as Mock).mock.calls.at(-1)).toEqual([session, { name: 'o1', app: 'Ghostty' }, 'o1'])
    } finally { await session.stop() }
  })

  it('a dial that says appFilter lands on the shown app\'s first agent, and a pick of the shown app still sends nothing', async () => {
    const { host, pickApp } = appHost()
    const { session, port } = await connect(host)
    try {
      await greet(port, { appFilter: 'v1' })
      expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'g1' }])
      port.sent.length = 0
      port.say({ t: 'app.pick', app: 'ghostty' })
      await vi.waitFor(() => expect(pickApp).toHaveBeenCalled())
      await settle()
      const LIST = new Set(['apps', 'agents.begin', 'agent', 'agents.end', 'focus'])
      expect(port.sent.filter((m) => LIST.has(m.t as string))).toEqual([])
    } finally { await session.stop() }
  })

  it('a machine list after an empty one lands on its first agent', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let rows: CableAgent[] = []
    const { session, port } = await landed(() => machine(rows))
    try {
      expect(focuses(port)).toEqual([])
      vi.advanceTimersByTime(1_100)
      rows = RING
      await session.syncAgents()
      expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'o1' }])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a ring that replaces a ring with agents sends no landing', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    try {
      let rows = RING
      const { session, port } = await landed(() => machine(rows))
      try {
        expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'o1' }])
        port.sent.length = 0
        vi.advanceTimersByTime(1_100)
        rows = OTHER
        await session.syncAgents()
        expect(port.types()).toContain('agents.end')
        expect(focuses(port)).toEqual([])
      } finally { await session.stop() }
      // The dial held the window's tab, and its window shut: the machine list replaces a list with agents.
      let open = true
      const shut = await landed(() => open ? WINDOW : machine(RING))
      try {
        vi.advanceTimersByTime(1_100)
        open = false
        await shut.session.syncAgents()
        expect(shut.port.sent.filter((m) => m.t === 'agents.end').at(-1)).toMatchObject({ view: 'machine' })
        expect(focuses(shut.port)).toEqual([])
      } finally { await shut.session.stop() }
    } finally { vi.useRealTimers() }
  })

  it('a record in the list is re-asserted, not the first agent', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let rows = RING
    const { session, port } = await landed(() => machine(rows))
    try {
      expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'o1' }])
      vi.advanceTimersByTime(751)
      port.say({ t: 'focus', agentId: 'h1' })
      await settle()
      port.sent.length = 0
      vi.advanceTimersByTime(1_100)
      rows = [...RING, row('n1', 'ghostty')]
      await session.syncAgents()
      expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'h1' }])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  /** Landed on RING, turned by hand to h1 once the landing's 750 ms passed, unplugged, and plugged in again. */
  async function turnedThenReplugged(ports: LoopbackPort[], before: () => void = () => {}) {
    await vi.waitFor(() => expect(ports).toHaveLength(1))
    await greet(ports[0])
    expect(focuses(ports[0])).toEqual([{ t: 'focus', agentId: 'o1' }])
    vi.advanceTimersByTime(751)
    ports[0].say({ t: 'focus', agentId: 'h1' })
    await ports[0].close('unplugged')
    // The tick reopens a port 2 s after it last opened one.
    vi.advanceTimersByTime(2_000)
    await vi.waitFor(() => expect(ports).toHaveLength(2), NEXT_TICKS)
    before()
    await greet(ports[1])
    return ports[1]
  }

  it('a reattach keeps the person\'s place: a record further down the new ring is re-asserted', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { session, ports } = replugging(() => machine(RING))
    try {
      const again = await turnedThenReplugged(ports)
      expect(focuses(again)).toEqual([{ t: 'focus', agentId: 'h1' }])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a reattach whose record names an agent of another ring lands on the first agent', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let rows = RING
    const { session, ports } = replugging(() => machine(rows))
    try {
      const again = await turnedThenReplugged(ports, () => { rows = OTHER })
      expect(focuses(again)).toEqual([{ t: 'focus', agentId: 'x1' }])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a follow in flight lands only its own agent', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    /** The list fills and the follow starts in one synchronous step, so the session's own tick cannot push the list first. */
    const following = async (agentId: string) => {
      let rows: CableAgent[] = []
      const c = await landed(() => machine(rows))
      vi.advanceTimersByTime(1_100)
      rows = RING
      await c.session.followApp('mac-local', agentId)
      return c
    }
    try {
      const onRing = await following('h1')
      try {
        expect(focuses(onRing.port).length).toBeGreaterThan(0)
        expect(focuses(onRing.port).every((m) => m.agentId === 'h1')).toBe(true)
      } finally { await onRing.session.stop() }
      const offRing = await following('zz')
      try {
        expect(focuses(offRing.port)).toEqual([{ t: 'focus', agentId: 'zz' }])
      } finally { await offRing.session.stop() }
    } finally { vi.useRealTimers() }
  })

  // A follow writes its record before its push and its focus after it. The unplug in between ends it with no focus sent,
  // and the dial comes back holding nothing: no follow is in flight any more, and nothing else will land it.
  it('a follow the unplug cut short leaves none in flight: the next attach lands on the first agent', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let rows = RING
    let reads = 0
    let gate: Promise<void> | undefined
    const { session, ports } = replugging(async () => {
      reads++
      await gate
      return machine(rows)
    })
    try {
      await vi.waitFor(() => expect(ports).toHaveLength(1))
      await greet(ports[0])
      expect(focuses(ports[0])).toEqual([{ t: 'focus', agentId: 'o1' }])
      // The follow's push waits on its read while the dial is unplugged.
      let release!: () => void
      gate = new Promise((resolve) => { release = resolve })
      const before = reads
      const following = session.followApp('mac-local', 'h1')
      await vi.waitFor(() => expect(reads).toBeGreaterThan(before))
      await ports[0].close('unplugged')
      rows = OTHER
      gate = undefined
      release()
      await following
      expect(focuses(ports[0])).toEqual([{ t: 'focus', agentId: 'o1' }])
      // The tick reopens a port 2 s after it last opened one.
      vi.advanceTimersByTime(2_000)
      await vi.waitFor(() => expect(ports).toHaveLength(2), NEXT_TICKS)
      await greet(ports[1])
      expect(focuses(ports[1])).toEqual([{ t: 'focus', agentId: 'x1' }])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a window\'s tab with no record sends no focus', async () => {
    const { session, port } = await landed(() => WINDOW)
    try {
      expect(port.types()).toContain('agents.end')
      expect(focuses(port)).toEqual([])
    } finally { await session.stop() }
  })

  it('a dial that asks agents.list while its port stays open is landed on the first agent, or has its record re-asserted', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    try {
      let rows = RING
      const { session, port } = await landed(() => machine(rows))
      try {
        expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'o1' }])
        vi.advanceTimersByTime(751)
        port.say({ t: 'focus', agentId: 'h1' })
        vi.advanceTimersByTime(1_100)
        rows = OTHER
        await session.syncAgents()
        expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'o1' }])
        port.sent.length = 0
        // The dial's silence rule emptied its list while the port stayed open, and it asks for the list.
        port.say({ t: 'agents.list' })
        await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
        expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'x1' }])
        expect(port.types().indexOf('focus')).toBeGreaterThan(port.types().lastIndexOf('agents.end'))
        expect(port.isOpen).toBe(true)
      } finally { await session.stop() }
      const kept = await landed(() => machine(RING))
      try {
        expect(focuses(kept.port)).toEqual([{ t: 'focus', agentId: 'o1' }])
        vi.advanceTimersByTime(751)
        kept.port.say({ t: 'focus', agentId: 'h1' })
        kept.port.sent.length = 0
        kept.port.say({ t: 'agents.list' })
        await vi.waitFor(() => expect(kept.port.types()).toContain('notif.replace'))
        expect(focuses(kept.port)).toEqual([{ t: 'focus', agentId: 'h1' }])
        expect(kept.port.isOpen).toBe(true)
      } finally { await kept.session.stop() }
    } finally { vi.useRealTimers() }
  })

  it('in the 750 ms after the landing a swipe is dropped, and the first swipe after them moves the dial', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    try {
      const { session, port, host } = await landed(() => machine(RING), {}, ECHOING)
      const shown = () => (host.dialShows as Mock).mock.calls.at(-1)?.[2]
      try {
        expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'o1' }])
        port.say({ t: 'focus', agentId: 'h1' })
        await settle()
        expect(host.focus).not.toHaveBeenCalled()
        expect(shown()).toBe('o1')
        vi.advanceTimersByTime(751)
        port.say({ t: 'focus', agentId: 'h1' })
        await settle()
        expect(host.focus).toHaveBeenCalledWith('h1')
        expect(shown()).toBe('h1')
      } finally { await session.stop() }
      // A focus on the landed agent within the 750 ms is taken as the landing's echo: no hand moved the dial.
      const echoed = await landed(() => machine(RING), { turned: vi.fn() }, ECHOING)
      try {
        echoed.port.say({ t: 'focus', agentId: 'o1' })
        await settle()
        expect(echoed.host.focus).not.toHaveBeenCalled()
        expect(echoed.host.turned).not.toHaveBeenCalled()
      } finally { await echoed.session.stop() }
    } finally { vi.useRealTimers() }
  })

  const said = (host: CableHost) => (host.log as Mock).mock.calls.map(([line]) => line as string)
  // The Linux sequence: the first ring goes out as `sf`, xdg-mime's answer turns it `svf` a tick later, and each push
  // re-asserts the record. A turn 400 ms after the second push was dropped while the session waited for an echo.
  const SAME_RING = (caps: string) => [row('a1', 'ghostty', caps), row('b1', 'ghostty', caps)]
  it.each([
    ['current firmware', { fw: '0.0.94' }],
    ['a greeting with no fw', {}],
    ['a Harness Pro on an old-looking fw', { board: 'pro', fw: '0.0.1' }],
  ])('a turn 400 ms after the same ring re-pushed with new caps is taken: %s', async (_, hello) => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let caps = 'sf'
    const { session, port, host } = await landed(() => machine(SAME_RING(caps)), { turned: vi.fn(), log: vi.fn() }, hello)
    try {
      vi.advanceTimersByTime(1_100)
      caps = 'svf'
      await session.syncAgents()
      expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'a1' }, { t: 'focus', agentId: 'a1' }])
      vi.advanceTimersByTime(400)
      port.say({ t: 'focus', agentId: 'b1' })
      await settle()
      expect(host.focus).toHaveBeenCalledWith('b1')
      expect(host.turned).toHaveBeenCalledTimes(1)
      expect(said(host).filter((l) => l.includes('dropped dial focus'))).toEqual([])
      port.sent.length = 0
      vi.advanceTimersByTime(1_100)
      caps = 's'
      await session.syncAgents()
      expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'b1' }])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('on firmware older than 0.0.59 the same turn is still dropped as an echo', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let caps = 'sf'
    const { session, port, host } = await landed(() => machine(SAME_RING(caps)), { turned: vi.fn(), log: vi.fn() }, ECHOING)
    try {
      vi.advanceTimersByTime(1_100)
      caps = 'svf'
      await session.syncAgents()
      expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'a1' }, { t: 'focus', agentId: 'a1' }])
      vi.advanceTimersByTime(400)
      port.say({ t: 'focus', agentId: 'b1' })
      await settle()
      expect(host.focus).not.toHaveBeenCalled()
      expect(host.turned).not.toHaveBeenCalled()
      expect(said(host)).toContain('cable: dropped dial focus b1 — waiting for a1')
    } finally { await session.stop(); vi.useRealTimers() }
  })

  // A dial updated in place greets again on the same port: the rule reads the latest greeting, not the first.
  it('a dial that greets again on 0.0.94 after 0.0.58 has its turns taken from then on', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { session, port, host } = await landed(() => machine(SAME_RING('svf')), { log: vi.fn() }, ECHOING)
    try {
      vi.advanceTimersByTime(1_100)
      port.sent.length = 0
      const before = said(host).length
      await greet(port, { fw: '0.0.94' })
      expect(focuses(port)).toContainEqual({ t: 'focus', agentId: 'a1' })
      vi.advanceTimersByTime(400)
      port.say({ t: 'focus', agentId: 'b1' })
      await settle()
      expect(host.focus).toHaveBeenCalledWith('b1')
      expect(said(host).slice(before).filter((l) => l.includes('dropped dial focus'))).toEqual([])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  // The same update, greeting inside a window a push opened for 0.0.58: no echo of it is coming from the new firmware.
  it('a window opened for 0.0.58 closes when the dial greets again on 0.0.94', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let caps = 'sf'
    const { session, port, host } = await landed(() => machine(SAME_RING(caps)), { log: vi.fn() }, ECHOING)
    try {
      vi.advanceTimersByTime(1_100)
      caps = 'svf'
      await session.syncAgents()
      port.sent.length = 0
      await greet(port, { fw: '0.0.94' })
      expect(focuses(port)).toContainEqual({ t: 'focus', agentId: 'a1' })
      port.say({ t: 'focus', agentId: 'b1' })
      await settle()
      expect(host.focus).toHaveBeenCalledWith('b1')
      expect(said(host).filter((l) => l.includes('dropped dial focus'))).toEqual([])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  // A greeting on the same firmware is a keepalive: the 0.0.58 dial's echo is still coming, so its window stays.
  it('a window opened for 0.0.58 stays when the dial greets again on 0.0.58', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let caps = 'sf'
    const { session, port, host } = await landed(() => machine(SAME_RING(caps)), { log: vi.fn() }, ECHOING)
    try {
      vi.advanceTimersByTime(1_100)
      caps = 'svf'
      await session.syncAgents()
      port.say({ ...HELLO, ...ECHOING })
      await settle()
      port.say({ t: 'focus', agentId: 'b1' })
      await settle()
      expect(host.focus).not.toHaveBeenCalled()
      expect(said(host)).toContain('cable: dropped dial focus b1 — waiting for a1')
    } finally { await session.stop(); vi.useRealTimers() }
  })
})

describe('which dial echoes a move code made', () => {
  it.each([
    ['0.0.58', undefined, true], ['0.0.1', undefined, true], ['0.0.58-dev', undefined, true],
    ['0.0.59', undefined, false], ['0.0.94', undefined, false], ['0.1.0-dev', undefined, false], ['1.0.0', undefined, false],
    ['?', undefined, false], [null, undefined, false],
    ['0.0.1', 'pro', false], ['0.0.99-pod', 'pro', false], ['0.1.16', 'pro', false],
    ['0.0.1', 'max', false], ['0.0.99-dev', 'max', false],
  ] as const)('fw %s, board %s: %s', (fw, board, echoes) => {
    expect(echoesCodeMoves(fw, board)).toBe(echoes)
  })
})

// The dial's carousel holds 16 tiles and adds a list's agents before it removes the old ones: a ring pushed over a full
// one lost every agent the dial did not hold, and the dial sat on "Choose a pane" (Diego, 2026-11-20 17:32:40). "The
// tick" here is an explicit sync after the fake clock moved: the session's own interval reads the clock as it is.
describe('a ring that would overflow the dial goes in two steps (docs/plans/2026-11-20-dial-orca-pick-choose-pane-design.md)', () => {
  type Snapshot = Awaited<ReturnType<NonNullable<CableHost['listAgentSnapshot']>>>
  const SIXTEEN = Array.from({ length: 16 }, (_, i) => row(`f${i}`, 'ghostty'))
  const ORCA = [row('o1', 'orca'), row('o2', 'orca')]
  /** Two of SIXTEEN, f5 and f3, among two agents the dial does not hold: 18 with the sixteen. */
  const MIXED = [row('n1', 'ghostty'), SIXTEEN[5], row('n2', 'ghostty'), SIXTEEN[3]]
  const machine = (agents: CableAgent[]): Snapshot => ({ agents, tab: '', total: agents.length, view: 'machine' as const })
  const tabOf = (agents: CableAgent[], tab: string): Snapshot => ({ agents, tab, total: agents.length })
  const ids = (agents: CableAgent[]) => agents.map((a) => a.id)
  /** Each agents.begin…agents.end sent from `from` on, as its agents' ids. */
  const lists = (port: LoopbackPort, from = 0) => {
    const out: string[][] = []
    let list: string[] | null = null
    for (const m of port.sent.slice(from)) {
      if (m.t === 'agents.begin') list = []
      else if (m.t === 'agent' && list) list.push(m.id as string)
      else if (m.t === 'agents.end' && list) { out.push(list); list = null }
    }
    return out
  }
  const focuses = (port: LoopbackPort, from = 0) => port.sent.slice(from).filter((m) => m.t === 'focus')
  /** The lists' ends and the focuses from `from` on, in the order they went. */
  const order = (port: LoopbackPort, from = 0) => port.types().slice(from).filter((t) => t === 'agents.end' || t === 'focus')
  const said = (host: CableHost) => (host.log as Mock).mock.calls.map(([line]) => line as string)
  const splitLines = (host: CableHost) => said(host).filter((line) => line.includes('agents split'))

  /** Waited for to the drawer, the attach push's last frame: the list and any focus after it have been sent. */
  async function greet(port: LoopbackPort, hello: Record<string, unknown> = {}) {
    port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', ...hello })
    await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
  }
  async function landed(snapshot: () => Snapshot, hello: Record<string, unknown> = {}) {
    const c = await connect(makeHost({ dialShows: vi.fn(), log: vi.fn(), listAgentSnapshot: async () => snapshot() }))
    await greet(c.port, hello)
    return c
  }
  /** Landed on SIXTEEN (its face on f0), then, a push gap later, the ring is `next`: a split's step 1 goes. */
  async function split(next: CableAgent[]) {
    let rows = SIXTEEN
    const c = await landed(() => machine(rows))
    const mark = c.port.sent.length
    vi.advanceTimersByTime(1_100)
    rows = next
    await c.session.syncAgents()
    return { ...c, mark }
  }

  it('a full dial pushed a ring it holds none of gets an empty list, then the ring and a focus on its first agent a second later', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { session, port, host, mark } = await split(ORCA)
    try {
      expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'f0' }])
      expect(lists(port, mark)).toEqual([[]])
      expect(focuses(port, mark)).toEqual([])
      expect((host.dialShows as Mock).mock.calls.at(-1)).toEqual([session, null, null])
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([[]])
      vi.advanceTimersByTime(1_000)
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([[], ['o1', 'o2']])
      expect(focuses(port, mark)).toEqual([{ t: 'focus', agentId: 'o1' }])
      expect(order(port, mark)).toEqual(['agents.end', 'agents.end', 'focus'])
      expect((host.dialShows as Mock).mock.calls.at(-1)).toEqual([session, { name: 'o1', app: 'Orca' }, 'o1'])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a ring that keeps some of a full dial\'s agents sends those first, in the new order, and re-asserts the record after each step', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let rows = SIXTEEN
    const { session, port } = await landed(() => machine(rows))
    try {
      vi.advanceTimersByTime(751)
      port.say({ t: 'focus', agentId: 'f3' })
      await settle()
      const mark = port.sent.length
      vi.advanceTimersByTime(1_100)
      rows = MIXED
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([['f5', 'f3']])
      vi.advanceTimersByTime(1_000)
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([['f5', 'f3'], ['n1', 'f5', 'n2', 'f3']])
      expect(order(port, mark)).toEqual(['agents.end', 'focus', 'agents.end', 'focus'])
      expect(focuses(port, mark)).toEqual([{ t: 'focus', agentId: 'f3' }, { t: 'focus', agentId: 'f3' }])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a forced push that splits (a pick\'s switched) holds its second step a second, its apps frame going once with the first', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { host, state } = appHost()
    state.rings.ghostty = SIXTEEN
    const { session, port } = await connect(host)
    try {
      await greet(port, { appFilter: 'v1' })
      const mark = port.sent.length
      const apps = () => port.sent.slice(mark).filter((m) => m.t === 'apps')
      port.say({ t: 'app.pick', app: 'vscode' })
      await vi.waitFor(() => expect(lists(port, mark)).toHaveLength(1))
      expect(lists(port, mark)).toEqual([[]])
      expect(apps()).toEqual([expect.objectContaining({ shown: 'vscode' })])
      expect(port.types().slice(mark).indexOf('apps')).toBeLessThan(port.types().slice(mark).indexOf('agents.begin'))
      await session.syncAgents(true)
      expect(lists(port, mark)).toEqual([[]])
      vi.advanceTimersByTime(1_000)
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([[], ['v1', 'v2']])
      expect(focuses(port, mark)).toEqual([{ t: 'focus', agentId: 'v1' }])
      expect(apps()).toHaveLength(1)
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a pick whose list the hold keeps moves no record onto the ring the dial is leaving, and its list later sends no focus', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { host, state, pickApp } = appHost()
    state.rings.ghostty = SIXTEEN
    // f5 is on VS Code's page too, as an agent in tmux is on its terminal app's page and on tmux's.
    state.rings.vscode = [row('v1', 'vscode'), row('f5', 'vscode')]
    const { session, port } = await connect(host)
    try {
      await greet(port, { appFilter: 'v1' })
      expect(session.focusRecorded()).toBe('f0')
      vi.advanceTimersByTime(1_100)
      // f0 leaves Ghostty's ring: the split's step 1, f5 and f3, goes and holds the next list a second.
      state.rings.ghostty = MIXED
      await session.syncAgents()
      const mark = port.sent.length
      port.say({ t: 'app.pick', app: 'vscode' })
      await vi.waitFor(() => expect(pickApp).toHaveBeenCalled())
      await settle()
      expect(lists(port, mark)).toEqual([])
      expect(session.focusRecorded()).toBe('f0')
      vi.advanceTimersByTime(1_000)
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([['v1', 'f5']])
      expect(focuses(port, mark)).toEqual([])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a window tab\'s list that splits waits the hold too, and a list naming only held agents goes at once', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    try {
      let rows = tabOf(SIXTEEN, 't1')
      const other = await landed(() => rows)
      try {
        const mark = other.port.sent.length
        rows = tabOf(ORCA, 't2')
        await other.session.syncAgents()
        expect(lists(other.port, mark)).toEqual([[]])
        vi.advanceTimersByTime(500)
        await other.session.syncAgents()
        expect(lists(other.port, mark)).toEqual([[]])
        vi.advanceTimersByTime(500)
        await other.session.syncAgents()
        expect(lists(other.port, mark)).toEqual([[], ['o1', 'o2']])
        // A tab never lands: the window says where the dial goes.
        expect(focuses(other.port)).toEqual([])
      } finally { await other.session.stop() }
      rows = tabOf(SIXTEEN, 't1')
      const shrunk = await landed(() => rows)
      try {
        const mark = shrunk.port.sent.length
        rows = tabOf(MIXED, 't2')
        await shrunk.session.syncAgents()
        expect(lists(shrunk.port, mark)).toEqual([['f5', 'f3']])
        vi.advanceTimersByTime(300)
        rows = tabOf([SIXTEEN[5]], 't2')
        await shrunk.session.syncAgents()
        expect(lists(shrunk.port, mark)).toEqual([['f5', 'f3'], ['f5']])
      } finally { await shrunk.session.stop() }
    } finally { vi.useRealTimers() }
  })

  it('the hold lasts while the dial\'s voice is open and a second after it closes', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { session, port, mark } = await split(ORCA)
    try {
      expect(lists(port, mark)).toEqual([[]])
      vi.advanceTimersByTime(100)
      port.say({ t: 'voice.begin', uploadId: 'u1' })
      await settle()
      vi.advanceTimersByTime(2_000)
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([[]])
      port.say({ t: 'voice.abort', uploadId: 'u1' })
      await settle()
      vi.advanceTimersByTime(900)
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([[]])
      vi.advanceTimersByTime(200)
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([[], ['o1', 'o2']])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a port open and the dial\'s agents.list end the hold', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    try {
      let rows = SIXTEEN
      const ports: LoopbackPort[] = []
      const host = makeHost({ log: vi.fn(), listAgentSnapshot: async () => machine(rows) })
      const session = new CableSession(host, tmpLog(), async (onData, onClosed) => {
        const next = new LoopbackPort(onData, onClosed)
        ports.push(next)
        return next
      })
      session.start()
      try {
        await vi.waitFor(() => expect(ports).toHaveLength(1))
        await greet(ports[0])
        vi.advanceTimersByTime(1_100)
        rows = ORCA
        await session.syncAgents()
        expect(lists(ports[0])).toEqual([ids(SIXTEEN), []])
        await ports[0].close('unplugged')
        // The tick reopens a port 2 s after it last opened one: here 900 ms after the split, inside its hold.
        vi.advanceTimersByTime(900)
        await vi.waitFor(() => expect(ports).toHaveLength(2), NEXT_TICKS)
        await greet(ports[1])
        expect(lists(ports[1])).toEqual([['o1', 'o2']])
        expect(focuses(ports[1])).toEqual([{ t: 'focus', agentId: 'o1' }])
        expect(splitLines(host)).toHaveLength(1)
      } finally { await session.stop() }
      const { session: asked, port, mark } = await split(ORCA)
      try {
        expect(lists(port, mark)).toEqual([[]])
        port.say({ t: 'agents.list' })
        await vi.waitFor(() => expect(port.types().slice(mark)).toContain('notif.replace'))
        expect(lists(port, mark)).toEqual([[], ['o1', 'o2']])
        expect(focuses(port, mark)).toEqual([{ t: 'focus', agentId: 'o1' }])
      } finally { await asked.stop() }
    } finally { vi.useRealTimers() }
  })

  it('a ring that fits with the old one in sixteen goes in one step', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const SIX = Array.from({ length: 6 }, (_, i) => row(`s${i}`, 'ghostty'))
    let rows = SIXTEEN.slice(0, 10)
    const { session, port, host } = await landed(() => machine(rows))
    try {
      const mark = port.sent.length
      vi.advanceTimersByTime(1_100)
      rows = SIX
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([ids(SIX)])
      expect(splitLines(host)).toEqual([])
      // A ring that replaces agents does not land, as before.
      expect(focuses(port, mark)).toEqual([])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('the split line is said once a split, with counts only', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    try {
      for (const [next, line, push] of [
        [ORCA, 'cable: agents split · 0 kept · 2 in ring', 'cable: agents → 0 of 2'],
        [MIXED, 'cable: agents split · 2 kept · 4 in ring', 'cable: agents → 2 of 4'],
      ] as const) {
        const { session, host } = await split(next)
        try {
          // A held push, then step 2.
          await session.syncAgents()
          vi.advanceTimersByTime(1_000)
          await session.syncAgents()
          expect(splitLines(host)).toEqual([line])
          expect(said(host)[said(host).indexOf(line) + 1]).toBe(push)
        } finally { await session.stop() }
      }
    } finally { vi.useRealTimers() }
  })

  it('a tab of more than sixteen agents after an empty dial goes in one push, and over a full dial in two, never three', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const TWENTY = Array.from({ length: 20 }, (_, i) => row(`t${i}`, 'ghostty'))
    try {
      let rows = tabOf([], 't1')
      const empty = await landed(() => rows)
      try {
        const mark = empty.port.sent.length
        rows = tabOf(TWENTY, 't1')
        await empty.session.syncAgents()
        expect(lists(empty.port, mark)).toEqual([ids(TWENTY)])
        expect(splitLines(empty.host)).toEqual([])
      } finally { await empty.session.stop() }
      rows = tabOf(SIXTEEN, 't1')
      const full = await landed(() => rows)
      try {
        const mark = full.port.sent.length
        rows = tabOf(TWENTY, 't1')
        await full.session.syncAgents()
        vi.advanceTimersByTime(1_000)
        await full.session.syncAgents()
        expect(lists(full.port, mark)).toEqual([[], ids(TWENTY)])
        for (let i = 0; i < 2; i++) {
          vi.advanceTimersByTime(1_000)
          await full.session.syncAgents()
        }
        expect(lists(full.port, mark)).toEqual([[], ids(TWENTY)])
      } finally { await full.session.stop() }
    } finally { vi.useRealTimers() }
  })

  it('only the first sixteen rows of a list count, the ring\'s and the dial\'s: a tab that grows in front splits, one that loses a row past them does not', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    try {
      // The dial keeps n1 and f0…f14 of the grown tab: f15 goes in step 1, so n1 then has a place.
      const GROWN = [row('n1', 'ghostty'), ...SIXTEEN]
      let rows = tabOf(SIXTEEN, 't1')
      const grown = await landed(() => rows)
      try {
        const mark = grown.port.sent.length
        rows = tabOf(GROWN, 't1')
        await grown.session.syncAgents()
        expect(lists(grown.port, mark)).toEqual([ids(SIXTEEN.slice(0, 15))])
        expect(splitLines(grown.host)).toEqual(['cable: agents split · 15 kept · 17 in ring'])
        vi.advanceTimersByTime(1_000)
        await grown.session.syncAgents()
        expect(lists(grown.port, mark)).toEqual([ids(SIXTEEN.slice(0, 15)), ids(GROWN)])
      } finally { await grown.session.stop() }
      // The dial holds t0…t15 of twenty; t17 was never a tile.
      const TWENTY = Array.from({ length: 20 }, (_, i) => row(`t${i}`, 'ghostty'))
      const SHORTER = TWENTY.filter((a) => a.id !== 't17')
      rows = tabOf(TWENTY, 't1')
      const shorter = await landed(() => rows)
      try {
        const mark = shorter.port.sent.length
        rows = tabOf(SHORTER, 't1')
        await shorter.session.syncAgents()
        expect(lists(shorter.port, mark)).toEqual([ids(SHORTER)])
        expect(splitLines(shorter.host)).toEqual([])
      } finally { await shorter.session.stop() }
    } finally { vi.useRealTimers() }
  })

  it('back on the window\'s tab from a full app ring, the record moves to the window\'s agent and no focus names the agent left on the tab', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { host, state } = appHost()
    state.window = true
    // The app's ring grows to sixteen while shown, so nothing lands the dial on it: the record keeps a1, where a hand
    // left the dial on the tab.
    state.rings.ghostty = SIXTEEN.slice(0, 3)
    const { session, port } = await connect(host)
    try {
      await greet(port, { appFilter: 'v1' })
      port.say({ t: 'focus', agentId: 'a1' })
      await vi.waitFor(() => expect(host.focus).toHaveBeenCalledWith('a1'))
      state.appView = true
      await session.viewChanged()
      vi.advanceTimersByTime(1_100)
      state.rings.ghostty = SIXTEEN
      await session.syncAgents()
      expect(lists(port).at(-1)).toEqual(ids(SIXTEEN))
      const mark = port.sent.length
      state.focus = { machineId: 'mac-local', agentId: 'a2' }
      state.appView = false
      await session.viewChanged()
      vi.advanceTimersByTime(1_000)
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([[], ['a1', 'a2']])
      expect(focuses(port, mark).length).toBeGreaterThan(0)
      expect(focuses(port, mark).every((m) => m.agentId === 'a2')).toBe(true)
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a follow in flight during the hold lands nothing first: its own focus, then the re-assert after the ring', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { session, port, mark } = await split(ORCA)
    try {
      await session.followApp('', 'o2')
      // Its list push is held; its focus goes with no list before it, and the firmware keeps it for the tile to come.
      expect(lists(port, mark)).toEqual([[]])
      expect(order(port, mark)).toEqual(['agents.end', 'focus'])
      vi.advanceTimersByTime(1_000)
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([[], ['o1', 'o2']])
      expect(order(port, mark)).toEqual(['agents.end', 'focus', 'agents.end', 'focus'])
      expect(focuses(port, mark)).toEqual([{ t: 'focus', agentId: 'o2' }, { t: 'focus', agentId: 'o2' }])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a second split inside the hold sends its first step at once and holds a second from it', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let rows = SIXTEEN
    const { session, port, host } = await landed(() => machine(rows))
    try {
      vi.advanceTimersByTime(751)
      port.say({ t: 'focus', agentId: 'f3' })
      await settle()
      const mark = port.sent.length
      vi.advanceTimersByTime(1_100)
      rows = MIXED
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([['f5', 'f3']])
      vi.advanceTimersByTime(400)
      // f3 and fifteen others: 17 with f5 and f3.
      const NEXT = [SIXTEEN[3], ...Array.from({ length: 15 }, (_, i) => row(`m${i + 1}`, 'ghostty'))]
      rows = NEXT
      await session.syncAgents(true)
      expect(lists(port, mark)).toEqual([['f5', 'f3'], ['f3']])
      expect(splitLines(host).at(-1)).toBe('cable: agents split · 1 kept · 16 in ring')
      // 1 200 ms after the first split, 800 after the second.
      vi.advanceTimersByTime(800)
      await session.syncAgents()
      expect(lists(port, mark)).toHaveLength(2)
      vi.advanceTimersByTime(200)
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([['f5', 'f3'], ['f3'], ids(NEXT)])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a split\'s first step that leaves an agent of the ring out restores it no second time', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let rows = SIXTEEN
    const c = await connect(makeHost({
      dialShows: vi.fn(), log: vi.fn(), listAgentSnapshot: async () => machine(rows),
      recentSummaries: async (id) => [{ recap: `${id} shipped`, text: `${id} shipped` }],
    }))
    const restores = () => c.port.sent.filter((m) => m.t === 'summary' && m.restore).map((m) => m.agentId)
    try {
      await greet(c.port)
      await vi.waitFor(() => expect(restores()).toEqual(ids(SIXTEEN)))
      const mark = c.port.sent.length
      vi.advanceTimersByTime(1_100)
      // f0 behind a new agent and fifteen it holds: step 1 is those fifteen, without f0; step 2 the ring, f0 in it.
      rows = [row('n1', 'ghostty'), ...SIXTEEN.slice(1), SIXTEEN[0]]
      await c.session.syncAgents()
      vi.advanceTimersByTime(1_000)
      await c.session.syncAgents()
      expect(lists(c.port, mark)).toEqual([ids(SIXTEEN.slice(1)), ids(rows)])
      // n2 is restored by a walk that starts after the split's own: when it lands, f0 would have.
      vi.advanceTimersByTime(1_100)
      rows = [...rows, row('n2', 'ghostty')]
      await c.session.syncAgents()
      await vi.waitFor(() => expect(restores()).toContain('n2'))
      expect(restores()).toEqual([...ids(SIXTEEN), 'n1', 'n2'])
    } finally { await c.session.stop(); vi.useRealTimers() }
  })

  it('a voice that opens after the hold ended holds nothing', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let rows = SIXTEEN
    const { session, port } = await landed(() => machine(rows))
    try {
      vi.advanceTimersByTime(1_100)
      rows = ORCA
      await session.syncAgents()
      vi.advanceTimersByTime(5_000)
      port.say({ t: 'voice.begin', uploadId: 'u2' })
      await settle()
      await session.syncAgents()
      expect(lists(port).at(-1)).toEqual(['o1', 'o2'])
      vi.advanceTimersByTime(1_100)
      rows = [...ORCA, row('o3', 'orca')]
      await session.syncAgents()
      expect(lists(port).at(-1)).toEqual(['o1', 'o2', 'o3'])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a voice whose end never came holds the second step no longer than a dial records', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let rows = SIXTEEN
    const { session, port } = await landed(() => machine(rows))
    try {
      // Its voice.end lost on the cable: the turn stays open here, while both dials stop recording at 600 s.
      port.say({ t: 'voice.begin', uploadId: 'u3' })
      await settle()
      const mark = port.sent.length
      // Each pong is the dial still there, so its silence rule, which ends a hold too, is not what ends this one.
      vi.advanceTimersByTime(600_000)
      port.say({ t: 'pong' })
      rows = ORCA
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([[]])
      vi.advanceTimersByTime(10_000)
      port.say({ t: 'pong' })
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([[]])
      vi.advanceTimersByTime(6_000)
      port.say({ t: 'pong' })
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([[], ['o1', 'o2']])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  // It replaces its whole list at agents.end and holds 32 (docs/plans/2026-11-30-pro-app-swipe-design.md §4).
  it('a Harness Pro is sent the ring whole', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let rows = SIXTEEN
    const { session, port, host } = await landed(() => machine(rows), PRO)
    try {
      const mark = port.sent.length
      vi.advanceTimersByTime(1_100)
      rows = ORCA
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([['o1', 'o2']])
      expect(splitLines(host)).toEqual([])
      expect(focuses(port, mark)).toEqual([])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a ring that keeps some of a Harness Pro\'s agents goes whole, in its order, with one re-assert of the record', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let rows = SIXTEEN
    const { session, port } = await landed(() => machine(rows), PRO)
    try {
      session.recordFocus('f3')
      const mark = port.sent.length
      vi.advanceTimersByTime(1_100)
      rows = MIXED
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([ids(MIXED)])
      expect(focuses(port, mark)).toEqual([{ t: 'focus', agentId: 'f3' }])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a Harness Pro\'s voice, open or closed just now, holds no list', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let rows = SIXTEEN
    const { session, port } = await landed(() => machine(rows), PRO)
    try {
      const mark = port.sent.length
      vi.advanceTimersByTime(1_100)
      rows = ORCA
      await session.syncAgents()
      port.say({ t: 'voice.begin', uploadId: 'u4' })
      await settle()
      vi.advanceTimersByTime(1_100)
      rows = MIXED
      await session.syncAgents()
      vi.advanceTimersByTime(900)
      port.say({ t: 'voice.abort', uploadId: 'u4' })
      await settle()
      vi.advanceTimersByTime(200)
      rows = [...MIXED, ...ORCA]
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([['o1', 'o2'], ids(MIXED), [...ids(MIXED), 'o1', 'o2']])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a Harness Pro that held no agent lands on the ring\'s first', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    let rows: CableAgent[] = []
    const { session, port } = await landed(() => machine(rows), PRO)
    try {
      const mark = port.sent.length
      vi.advanceTimersByTime(1_100)
      rows = ORCA
      await session.syncAgents()
      expect(lists(port, mark)).toEqual([['o1', 'o2']])
      expect(focuses(port, mark)).toEqual([{ t: 'focus', agentId: 'o1' }])
    } finally { await session.stop(); vi.useRealTimers() }
  })
})

describe('the app filter', () => {
  const LIST = new Set(['apps', 'agents.begin', 'agent', 'agents.end'])
  const listFrames = (port: LoopbackPort) => port.sent.filter((m) => LIST.has(m.t as string))
  const listTypes = (port: LoopbackPort) => listFrames(port).map((m) => m.t)

  async function greeted(host: CableHost, appFilter = true, fields: Record<string, unknown> = {}) {
    const c = await connect(host)
    c.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', ...(appFilter ? { appFilter: 'v1' } : {}), ...fields })
    await vi.waitFor(() => expect(c.port.types()).toContain('notif.replace'))
    return c
  }

  it('a dial that says appFilter v1 is sent apps, then the shown app\'s ring', async () => {
    const log = vi.fn()
    const { host } = appHost({ log })
    const { session, port } = await greeted(host)
    try {
      expect(listFrames(port)).toEqual([
        { t: 'apps', shown: 'ghostty', apps: [{ id: 'ghostty', name: 'Ghostty', count: 3, waiting: 0 }, { id: 'vscode', name: 'VS Code', count: 2, waiting: 1 }] },
        { t: 'agents.begin' },
        ...['g1', 'g2', 'g3'].map((id) => ({ t: 'agent', id, name: id, engine: 'claude', model: '', effort: '', machineId: 'mac-local', machine: 'MacBook Pro', host: 'ghostty', caps: 's' })),
        { t: 'agents.end', total: 3, tab: '', view: 'machine' },
      ])
      expect(log.mock.calls.map(([line]) => line)).toContainEqual(expect.stringMatching(/caps appFilter$/))
    } finally { await session.stop() }
  })

  it('a dial without appFilter is sent no apps frame, and asks for the single ring', async () => {
    const { host, asked } = appHost()
    const { session, port } = await greeted(host, false)
    try {
      expect(listTypes(port)).toEqual(['agents.begin', 'agent', 'agent', 'agent', 'agent', 'agent', 'agents.end'])
      expect(asked.length).toBeGreaterThan(0)
      expect(asked.every((opts) => opts?.apps === false)).toBe(true)
    } finally { await session.stop() }
  })

  it('the welcome lists apps.switch for a dial that says appFilter and a host that picks', async () => {
    const welcome = (port: LoopbackPort) => port.sent.find((m) => m.t === 'welcome')?.features
    const c = await greeted(appHost().host)
    try {
      expect(welcome(c.port)).toEqual(['voice.draft', 'agents.refresh', 'apps.switch', 'settings'])
    } finally { await c.session.stop() }
    const old = await greeted(appHost().host, false)
    try {
      expect(welcome(old.port)).toEqual(['voice.draft', 'agents.refresh', 'settings'])
    } finally { await old.session.stop() }
    const noPick = await greeted(appHost({ pickApp: undefined }).host)
    try {
      expect(welcome(noPick.port)).toEqual(['voice.draft', 'agents.refresh', 'settings'])
    } finally { await noPick.session.stop() }
  })

  it('the fullest round-dial welcome is nine names', async () => {
    const { host } = appHost({
      form: async () => ({ ok: false, active: false, error: 'test' }),
      visit: async () => ({ ok: false, active: false, error: 'test' }),
      selectPassage: async () => ({ ok: false, error: 'test' }),
      answerReviewed: async () => ({ ok: false, error: 'test' }),
    })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', appFilter: 'v1', questionTier: 'v1' })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      const features = port.sent.find((m) => m.t === 'welcome')?.features as string[]
      expect(features).toEqual(['voice.draft', 'agents.refresh', 'form', 'selection', 'visit', 'question.review', 'apps.switch', 'question.tier', 'settings'])
      // The dial drops every feature of a welcome that lists more than 16 names.
      expect(features.length).toBeLessThanOrEqual(16)
    } finally { await session.stop() }
  })

  it('with a window the tab\'s apps go before the tab\'s list, and a count change alone sends apps', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { host, state, asked, list } = appHost()
    state.window = state.tabApps = true
    const { session, port } = await greeted(host)
    try {
      expect(listTypes(port)).toEqual(['apps', 'agents.begin', 'agent', 'agent', 'agents.end'])
      expect(listFrames(port)[0]).toEqual({ t: 'apps', shown: 'harness', apps: list().apps })
      expect(asked).toContainEqual({ apps: true })
      port.sent.length = 0
      vi.advanceTimersByTime(1_100)
      state.rings.vscode = [row('v1', 'vscode', 'sf')]
      await session.syncAgents()
      expect(listFrames(port)).toEqual([{ t: 'apps', shown: 'harness', apps: list().apps }])
      port.sent.length = 0
      vi.advanceTimersByTime(1_100)
      await session.syncAgents()
      expect(listFrames(port)).toEqual([])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('app.pick on the tab that the host answers switched is sent apps and that app\'s ring at once', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { host, state, pickApp } = appHost()
    state.window = state.tabApps = true
    pickApp.mockImplementation((app: string): AppPick => { state.appView = true; state.shown = app; return 'switched' })
    const { session, port } = await greeted(host)
    try {
      port.sent.length = 0
      port.say({ t: 'app.pick', app: 'vscode' })
      await vi.waitFor(() => expect(listTypes(port)).toEqual(['apps', 'agents.begin', 'agent', 'agent', 'agents.end']))
      expect(listFrames(port)[0]).toMatchObject({ t: 'apps', shown: 'vscode' })
      expect(listFrames(port).at(-1)).toEqual({ t: 'agents.end', total: 2, tab: '', view: 'machine' })
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a count change alone sends apps and no agents.begin', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { host, state } = appHost()
    const { session, port } = await greeted(host)
    try {
      port.sent.length = 0
      vi.advanceTimersByTime(1_100)
      state.rings.vscode = [row('v1', 'vscode', 'sf')]
      await session.syncAgents()
      expect(listFrames(port)).toEqual([
        { t: 'apps', shown: 'ghostty', apps: [{ id: 'ghostty', name: 'Ghostty', count: 3, waiting: 0 }, { id: 'vscode', name: 'VS Code', count: 1, waiting: 1 }] },
      ])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('apps and the ring are held to one push a second; a forced push goes at once', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { host, state } = appHost()
    const { session, port } = await greeted(host)
    try {
      port.sent.length = 0
      state.waiting.vscode = 2
      vi.advanceTimersByTime(500)
      await session.syncAgents()
      expect(listFrames(port)).toEqual([])
      vi.advanceTimersByTime(600)
      await session.syncAgents()
      expect(listTypes(port)).toEqual(['apps'])
      port.sent.length = 0
      state.waiting.vscode = 0
      await session.syncAgents()
      expect(listFrames(port)).toEqual([])
      port.say({ t: 'agents.refresh' })
      await vi.waitFor(() => expect(listTypes(port)).toEqual(['apps', 'agents.begin', 'agent', 'agent', 'agent', 'agents.end']))
    } finally { await session.stop(); vi.useRealTimers() }
  })

  // The Pro reads the scope as the round dial does (O19, #4862): its pick and every list it is sent ask as the round's,
  // its lists with Harness kept among the tab's apps too (#5087).
  it.each(['switched', 'same', 'tabs', 'ignored'] as const)("a Harness Pro's pick and its lists ask as a round dial's, its lists keeping Harness: %s", async (answer) => {
    const appFocus = vi.fn()
    const { host, pickApp, asked } = appHost({ appFocus })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', ...PRO })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await session.syncAgents()
      expect(asked.at(-1)).toEqual({ apps: true, withHarness: true })
      pickApp.mockReturnValueOnce(answer)
      port.say({ t: 'app.pick', app: 'vscode' })
      await vi.waitFor(() => expect(pickApp.mock.calls).toEqual([['vscode']]))
      await session.syncAgents()
      for (const opts of asked) expect(opts).toEqual({ apps: true, withHarness: true })
      appFocus.mockClear()
      await session.viewChanged()
      expect(appFocus.mock.calls).toEqual([[{ apps: true }]])
    } finally { await session.stop() }
  })

  it('app.pick that switches is answered with apps and the new ring at once', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { host, pickApp, asked } = appHost()
    const { session, port } = await greeted(host)
    try {
      port.sent.length = 0
      port.say({ t: 'app.pick', app: 'vscode' })
      await vi.waitFor(() => expect(listTypes(port)).toEqual(['apps', 'agents.begin', 'agent', 'agent', 'agents.end']))
      expect(pickApp.mock.calls).toEqual([['vscode']])
      expect(asked.at(-1)).toEqual({ apps: true })
      expect(listFrames(port)[0]).toMatchObject({ t: 'apps', shown: 'vscode' })
      expect(listFrames(port).filter((m) => m.t === 'agent').map((m) => m.id)).toEqual(['v1', 'v2'])
      expect(listFrames(port).at(-1)).toEqual({ t: 'agents.end', total: 2, tab: '', view: 'machine' })
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('app.pick answered switched tells pickLanded with the recorded agent when the new ring holds it, else the ring\'s first row, after the ring is sent', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const sentAtPick: unknown[][] = []
    const { host, state } = appHost()
    const pickLanded = vi.fn((_app: string, _agentId: string | undefined) => { sentAtPick.push(listTypes(port)) })
    host.pickLanded = pickLanded
    // g2 runs in tmux inside Ghostty: on Ghostty's page and on tmux's.
    state.rings.tmux = [row('t1', 'tmux'), row('g2', 'tmux')]
    const { session, port } = await greeted(host)
    try {
      port.say({ t: 'focus', agentId: 'g2' })
      port.sent.length = 0
      port.say({ t: 'app.pick', app: 'tmux' })
      await vi.waitFor(() => expect(pickLanded).toHaveBeenCalledTimes(1))
      expect(pickLanded.mock.calls[0]).toEqual(['tmux', 'g2'])
      expect(sentAtPick[0]).toEqual(['apps', 'agents.begin', 'agent', 'agent', 'agents.end'])
      port.say({ t: 'app.pick', app: 'ghostty' })
      await vi.waitFor(() => expect(pickLanded).toHaveBeenCalledTimes(2))
      port.say({ t: 'focus', agentId: 'g3' })
      port.say({ t: 'app.pick', app: 'tmux' })
      await vi.waitFor(() => expect(pickLanded).toHaveBeenCalledTimes(3))
      expect(pickLanded.mock.calls[2]).toEqual(['tmux', 't1'])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  // #4686 plan proposal 1: the record kept the agent the dial left, so the host heard none and the first scroll went nowhere.
  it('app.pick answered switched to a ring without the recorded agent moves the record to its first row, and the host hears it', async () => {
    const dialShows = vi.fn<NonNullable<CableHost['dialShows']>>()
    const pickLanded = vi.fn()
    const { host } = appHost({ dialShows, pickLanded })
    const { session, port } = await greeted(host)
    try {
      port.say({ t: 'focus', agentId: 'g2' })
      await vi.waitFor(() => expect(dialShows.mock.calls.at(-1)).toEqual([session, { name: 'g2', app: 'Ghostty' }, 'g2']))
      port.say({ t: 'app.pick', app: 'vscode' })
      await vi.waitFor(() => expect(pickLanded).toHaveBeenCalled())
      expect(pickLanded.mock.calls).toEqual([['vscode', 'v1']])
      expect(session.focusRecorded()).toBe('v1')
      expect(dialShows.mock.calls.at(-1)).toEqual([session, { name: 'v1', app: 'VS Code' }, 'v1'])
    } finally { await session.stop() }
  })

  it('app.pick answered switched to a ring that holds the recorded agent keeps the record, and what the host hears, on it', async () => {
    const dialShows = vi.fn<NonNullable<CableHost['dialShows']>>()
    const pickLanded = vi.fn()
    const { host, state } = appHost({ dialShows, pickLanded })
    state.rings.tmux = [row('t1', 'tmux'), row('g2', 'tmux')]
    const { session, port } = await greeted(host)
    try {
      port.say({ t: 'focus', agentId: 'g2' })
      await vi.waitFor(() => expect(dialShows.mock.calls.at(-1)?.[2]).toBe('g2'))
      port.say({ t: 'app.pick', app: 'tmux' })
      await vi.waitFor(() => expect(pickLanded).toHaveBeenCalled())
      expect(pickLanded.mock.calls).toEqual([['tmux', 'g2']])
      expect(session.focusRecorded()).toBe('g2')
      expect(dialShows.mock.calls.at(-1)?.[2]).toBe('g2')
    } finally { await session.stop() }
  })

  it('app.pick answered same, ignored or tabs tells pickLanded nothing', async () => {
    const { host, pickApp } = appHost()
    const pickLanded = vi.fn()
    host.pickLanded = pickLanded
    const { session, port } = await greeted(host)
    try {
      pickApp.mockReturnValueOnce('same').mockReturnValueOnce('ignored').mockReturnValueOnce('tabs')
      port.say({ t: 'app.pick', app: 'ghostty' })
      port.say({ t: 'app.pick', app: 'cursor' })
      port.say({ t: 'app.pick', app: 'harness' })
      await vi.waitFor(() => expect(pickApp).toHaveBeenCalledTimes(3))
      await settle()
      expect(pickApp.mock.results.map((r) => r.value)).toEqual(['same', 'ignored', 'tabs'])
      expect(pickLanded).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })

  it('app.pick of the shown app sends nothing', async () => {
    const { host, pickApp } = appHost()
    const { session, port } = await greeted(host)
    try {
      port.sent.length = 0
      port.say({ t: 'app.pick', app: 'ghostty' })
      await vi.waitFor(() => expect(pickApp).toHaveBeenCalled())
      await settle()
      expect(listFrames(port)).toEqual([])
    } finally { await session.stop() }
  })

  it('a pick of an app with no agents sends apps again and no ring', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { host, list } = appHost()
    const { session, port } = await greeted(host)
    try {
      port.sent.length = 0
      port.say({ t: 'app.pick', app: 'cursor' })
      await vi.waitFor(() => expect(listFrames(port)).toEqual([{ t: 'apps', ...list() }]))
      await settle()
      expect(listTypes(port)).toEqual(['apps'])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('app.pick from a dial without appFilter, with no app, or with a 17-character app, is dropped', async () => {
    const without = appHost()
    const old = await greeted(without.host, false)
    try {
      old.port.say({ t: 'app.pick', app: 'vscode' })
      await settle()
      expect(without.pickApp).not.toHaveBeenCalled()
    } finally { await old.session.stop() }
    const { host, pickApp } = appHost()
    const { session, port } = await greeted(host)
    try {
      port.say({ t: 'app.pick' })
      port.say({ t: 'app.pick', app: '' })
      port.say({ t: 'app.pick', app: 7 })
      port.say({ t: 'app.pick', app: 'x'.repeat(17) })
      port.say({ t: 'app.pick', app: 'x'.repeat(16) })
      await vi.waitFor(() => expect(pickApp).toHaveBeenCalled())
      await settle()
      expect(pickApp.mock.calls).toEqual([['x'.repeat(16)]])
    } finally { await session.stop() }
  })

  it('a tapped notice for an agent in another app picks its app as a notice, pushes the ring and focuses the agent', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { host, pickApp } = appHost()
    const { session, port } = await greeted(host)
    try {
      port.sent.length = 0
      port.say({ t: 'agent.open', agentId: 'v1' })
      await vi.waitFor(() => expect(port.types()).toContain('focus'))
      expect(pickApp.mock.calls).toEqual([['vscode', 'notice']])
      expect(port.types().filter((t) => LIST.has(t) || t === 'focus')).toEqual(['apps', 'agents.begin', 'agent', 'agent', 'agents.end', 'focus'])
      expect(port.sent.find((m) => m.t === 'apps')).toMatchObject({ shown: 'vscode' })
      expect(port.sent.find((m) => m.t === 'focus')).toEqual({ t: 'focus', agentId: 'v1' })
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('after that turn an agent without f is not opened and gets no toast; one with f is opened', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { host } = appHost()
    const { session, port } = await greeted(host)
    try {
      port.sent.length = 0
      port.say({ t: 'agent.open', agentId: 'v2' })
      await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'focus', agentId: 'v2' }))
      await settle()
      expect(host.openAgent).not.toHaveBeenCalled()
      expect(port.types()).not.toContain('toast')
      port.say({ t: 'app.pick', app: 'ghostty' })
      await vi.waitFor(() => expect(port.sent.filter((m) => m.t === 'apps').at(-1)).toMatchObject({ shown: 'ghostty' }))
      port.say({ t: 'agent.open', agentId: 'v1' })
      await vi.waitFor(() => expect(host.openAgent).toHaveBeenCalledWith('v1', undefined))
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a tapped notice for an agent in the shown app does what it did before', async () => {
    const { host, pickApp } = appHost({ openAgent: vi.fn() })
    const { session, port } = await greeted(host)
    try {
      port.sent.length = 0
      port.say({ t: 'agent.open', agentId: 'g1' })
      await vi.waitFor(() => expect(host.openAgent).toHaveBeenCalledWith('g1', undefined))
      await settle()
      expect(pickApp.mock.calls).toEqual([['ghostty', 'notice']])
      expect(listFrames(port)).toEqual([])
    } finally { await session.stop() }
  })

  it('a question that opened by itself never switches the app', async () => {
    const { host, pickApp } = appHost({ openAgent: vi.fn() })
    const { session, port } = await greeted(host)
    try {
      port.sent.length = 0
      port.say({ t: 'agent.open', agentId: 'v1', reason: 'question' })
      await vi.waitFor(() => expect(host.openAgent).toHaveBeenCalledWith('v1', 'question'))
      await settle()
      expect(pickApp).not.toHaveBeenCalled()
      expect(listFrames(port)).toEqual([])
    } finally { await session.stop() }
  })

  it('restores recaps for the ring the dial holds, not the single ring', async () => {
    // The single ring is cut at 16 across apps, so an agent of the shown app can be missing from it.
    const { host } = appHost({
      listAgents: async () => [row('g1', 'ghostty')],
      recentSummaries: async () => [{ recap: 'shipped it', text: 'shipped it' }],
    })
    const { session, port } = await greeted(host)
    try {
      await vi.waitFor(() => expect(port.sent.filter((m) => m.t === 'summary' && m.restore).map((m) => m.agentId)).toEqual(['g1', 'g2', 'g3']))
    } finally { await session.stop() }
  })

  it('a switch landing on the restore read loses no recap: restores follow the ring the dial was sent', async () => {
    let port: LoopbackPort | undefined
    let switched = false
    const { host, state } = appHost({ recentSummaries: async () => [{ recap: 'shipped it', text: 'shipped it' }] })
    const read = host.listAgentSnapshot!
    // The first read after the ring went down switches the shown app first, as the app filter can.
    host.listAgentSnapshot = async (opts) => {
      if (!switched && port?.sent.some((m) => m.t === 'agents.end')) { switched = true; state.shown = 'vscode' }
      return read(opts)
    }
    const c = await connect(host)
    port = c.port
    const restores = () => c.port.sent.filter((m) => m.t === 'summary' && m.restore).map((m) => m.agentId)
    try {
      c.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', appFilter: 'v1' })
      await vi.waitFor(() => expect(c.port.types()).toContain('notif.replace'))
      await vi.waitFor(() => expect(restores()).toEqual(['g1', 'g2', 'g3']))
      const ringAt = c.port.sent.length
      c.port.say({ t: 'agents.refresh' })
      await vi.waitFor(() => expect(restores()).toEqual(['g1', 'g2', 'g3', 'v1', 'v2']))
      expect(switched).toBe(true)
      const after = c.port.sent.slice(ringAt)
      const begin = after.findIndex((m) => m.t === 'agents.begin')
      expect(begin).toBeGreaterThanOrEqual(0)
      expect(after.slice(begin).filter((m) => m.t === 'summary' && m.restore).map((m) => m.agentId)).toEqual(['v1', 'v2'])
    } finally { await c.session.stop() }
  })

  it('a switch while the restores read loses no recap: the new ring is restored, the old one when it is back', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    let reading = false
    const { host, state } = appHost({
      recentSummaries: async (id) => {
        // g4's history is a slow cloud read, and the switch lands while it is out.
        if (id === 'g4') { reading = true; await held }
        return [{ recap: `${id} shipped`, text: `${id} shipped` }]
      },
    })
    const c = await greeted(host)
    const restores = () => c.port.sent.filter((m) => m.t === 'summary' && m.restore).map((m) => m.agentId)
    try {
      await vi.waitFor(() => expect(restores()).toEqual(['g1', 'g2', 'g3']))
      state.rings.ghostty.push(row('g4', 'ghostty'))
      c.port.say({ t: 'agents.refresh' })
      await vi.waitFor(() => expect(reading).toBe(true))
      state.shown = 'vscode'
      const switchedAt = c.port.sent.length
      c.port.say({ t: 'agents.refresh' })
      await vi.waitFor(() => expect(c.port.sent.slice(switchedAt).map((m) => m.t)).toContain('agents.end'))
      release()
      // The ring the dial holds now is restored; g4, which it no longer holds, is not sent into it.
      await vi.waitFor(() => expect(restores()).toEqual(['g1', 'g2', 'g3', 'v1', 'v2']))
      await settle()
      expect(restores()).toEqual(['g1', 'g2', 'g3', 'v1', 'v2'])
      state.shown = 'ghostty'
      const backAt = c.port.sent.length
      c.port.say({ t: 'agents.refresh' })
      // Only g4, which the dial never got: a round dial keeps g1-g3's recaps while they are off its ring.
      await vi.waitFor(() => expect(restores()).toEqual(['g1', 'g2', 'g3', 'v1', 'v2', 'g4']))
      await settle()
      expect(restores()).toEqual(['g1', 'g2', 'g3', 'v1', 'v2', 'g4'])
      const back = c.port.sent.slice(backAt)
      expect(back.findIndex((m) => m.t === 'agents.end')).toBeLessThan(back.findIndex((m) => m.t === 'summary' && m.agentId === 'g4'))
    } finally { await c.session.stop() }
  })

  it('wants apps only while a dial that says appFilter is connected', async () => {
    const old = await greeted(appHost().host, false)
    try { expect(old.session.wantsApps).toBe(false) } finally { await old.session.stop() }
    const { session } = await greeted(appHost().host)
    expect(session.wantsApps).toBe(true)
    await session.stop()
    expect(session.wantsApps).toBe(false)
  })

  it("a prompt asks a dial that says appFilter for its own list: another app's agent has no tile there", async () => {
    const localFollowed = vi.fn()
    const { host, asked } = appHost({ localFollowed })
    const { session, port } = await greeted(host)
    try {
      port.sent.length = 0
      asked.length = 0
      await session.followLocal('v1', 'prompt')
      await session.followLocal('g2', 'prompt')
      expect(asked.length).toBeGreaterThan(0)
      expect(asked.every((opts) => opts?.apps === true)).toBe(true)
      expect(localFollowed.mock.calls).toEqual([['prompt', 'no-tile'], ['prompt', 'moved']])
      expect(port.sent.filter((m) => m.t === 'focus')).toEqual([{ t: 'focus', agentId: 'g2' }])
    } finally { await session.stop() }
  })

  it('a prompt asks a dial without appFilter for the single ring', async () => {
    const localFollowed = vi.fn()
    const { host, asked } = appHost({ localFollowed })
    const { session, port } = await greeted(host, false)
    try {
      port.sent.length = 0
      asked.length = 0
      await session.followLocal('v1', 'prompt')
      expect(asked.length).toBeGreaterThan(0)
      expect(asked.every((opts) => opts?.apps === false)).toBe(true)
      expect(localFollowed.mock.calls).toEqual([['prompt', 'moved']])
      expect(port.sent.filter((m) => m.t === 'focus')).toEqual([{ t: 'focus', agentId: 'v1' }])
    } finally { await session.stop() }
  })

  // With a window open (spec 2026-11-15-dial-follow-front-with-window).
  const VIEW = new Set([...LIST, 'swarms', 'focus'])
  const viewFrames = (port: LoopbackPort) => port.sent.filter((m) => VIEW.has(m.t as string))
  const focuses = (port: LoopbackPort) => port.sent.filter((m) => m.t === 'focus')
  const speak = (port: LoopbackPort, agentId: string, uploadId: string) => {
    port.say({ t: 'voice.begin', agentId, lang: 'en', sr: 16000, uploadId })
    for (const frame of heardClip()) port.pcm(frame)
    port.say({ t: 'voice.end', uploadId })
  }
  const voiceAnswered = (port: LoopbackPort) => port.types().some((t) => t === 'voice.transcript' || t === 'voice.error')

  /** The host's answers that differ by dial, watched from before the greeting. The dial then turns to g1 (no f), taps it
   *  and stops it, which asks each of them. `fields`: the rest of the hello. */
  async function asking(appFilter: boolean, window: boolean, fields: Record<string, unknown> = {}) {
    const { host, state } = appHost({ openAgent: vi.fn() })
    state.window = state.appView = window
    const spies = {
      listSwarms: vi.spyOn(host, 'listSwarms'), capsOf: vi.spyOn(host, 'capsOf'), hostOf: vi.spyOn(host, 'hostOf'),
      appOf: vi.spyOn(host, 'appOf'), markSeen: vi.spyOn(host, 'markSeen'), appFocus: vi.spyOn(host, 'appFocus'),
    }
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    try {
      const c = await greeted(host, appFilter, fields)
      // Past the 750 ms after a landing on g1, so the turn to g1 is a hand's and not taken as the landing's echo.
      vi.advanceTimersByTime(751)
      c.port.say({ t: 'focus', agentId: 'g1' })
      c.port.say({ t: 'agent.open', agentId: 'g1' })
      c.port.say({ t: 'turn.stop', agentId: 'g1' })
      await vi.waitFor(() => expect(c.port.types()).toContain('toast'))
      await settle()
      return { ...c, state, spies }
    } finally { vi.useRealTimers() }
  }
  const askedAs = (spies: Record<string, { mock: { calls: unknown[][] } }>, apps: boolean) => {
    for (const [name, spy] of Object.entries(spies)) {
      expect(spy.mock.calls.length, name).toBeGreaterThan(0)
      for (const call of spy.mock.calls) expect(call.at(-1), name).toEqual({ apps })
    }
  }

  it('a dial that says appFilter asks its host as itself', async () => {
    const { session, spies } = await asking(true, false)
    try {
      askedAs(spies, true)
    } finally { await session.stop() }
  })

  it('a dial without appFilter asks as itself, and follows the window as before', async () => {
    const { session, port, spies } = await asking(false, true)
    try {
      // It never asks which app an agent is in.
      const { appOf: _appOf, ...asks } = spies
      askedAs(asks, false)
      port.sent.length = 0
      await session.followApp('mac-local', 'a2')
      expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'a2' }])
    } finally { await session.stop() }
  })

  it("viewChanged on an app's ring: no tabs, then apps and the ring, inside the machine list's 1 s gap", async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { host, state, list } = appHost()
    state.window = true
    state.focus = { machineId: 'mac-local', agentId: 'a2' }
    const { session, port } = await greeted(host)
    try {
      // The greeting pushed the tab.
      port.sent.length = 0
      vi.advanceTimersByTime(100)
      state.appView = true
      await session.viewChanged()
      expect(viewFrames(port)).toEqual([
        { t: 'swarms', selected: '', items: [], tiles: [] },
        { t: 'apps', ...list() },
        { t: 'agents.begin' },
        ...['g1', 'g2', 'g3'].map((id) => ({ t: 'agent', id, name: id, engine: 'claude', model: '', effort: '', machineId: 'mac-local', machine: 'MacBook Pro', host: 'ghostty', caps: 's' })),
        { t: 'agents.end', total: 3, tab: '', view: 'machine' },
      ])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it("viewChanged back on the tab: the tabs, the tab's list, then the focus on the window's agent", async () => {
    const { host, state } = appHost()
    state.window = state.appView = true
    const { session, port } = await greeted(host)
    try {
      port.sent.length = 0
      state.focus = { machineId: 'mac-local', agentId: 'a2' }
      state.appView = false
      await session.viewChanged()
      const swarms = port.types().indexOf('swarms'), end = port.types().indexOf('agents.end')
      const focus = port.sent.findIndex((m) => m.t === 'focus' && m.agentId === 'a2')
      expect(swarms).toBeGreaterThanOrEqual(0)
      expect(end).toBeGreaterThan(swarms)
      expect(focus).toBeGreaterThan(end)
    } finally { await session.stop() }
  })

  it("viewChanged back on the tab lands on the window's agent without stepping onto the one the dial left the tab on", async () => {
    const { host, state } = appHost()
    state.window = true
    const { session, port } = await greeted(host)
    try {
      // A hand put the dial on a1 on the tab; the view then turned to Ghostty's ring, which a1 is not on.
      port.say({ t: 'focus', agentId: 'a1' })
      await vi.waitFor(() => expect(host.focus).toHaveBeenCalledWith('a1'))
      state.appView = true
      await session.viewChanged()
      port.sent.length = 0
      // The window's agent is a2 when the tab comes back.
      state.focus = { machineId: 'mac-local', agentId: 'a2' }
      state.appView = false
      await session.viewChanged()
      expect(focuses(port).map((m) => m.agentId)).not.toContain('a1')
      expect(focuses(port).at(-1)).toEqual({ t: 'focus', agentId: 'a2' })
    } finally { await session.stop() }
  })

  it("a list read that turns the view back to the tab lands the dial on the window's agent without stepping onto the one it left", async () => {
    const { host, state } = appHost()
    state.window = true
    const { session, port } = await greeted(host)
    try {
      port.say({ t: 'focus', agentId: 'a1' })
      await vi.waitFor(() => expect(host.focus).toHaveBeenCalledWith('a1'))
      state.appView = true
      await session.viewChanged()
      state.focus = { machineId: 'mac-local', agentId: 'a2' }
      port.sent.length = 0
      // As the host does when the shown app's ring empties: the read turns the view, answers with the tab, and the wiring
      // calls viewChanged on a microtask, after this very push has sent the tab's list.
      const read = host.listAgentSnapshot!
      let turned: Promise<void> | undefined
      host.listAgentSnapshot = async (opts) => {
        if (opts?.apps && state.appView) {
          state.appView = false
          queueMicrotask(() => { turned = session.viewChanged() })
        }
        return read(opts)
      }
      await session.syncAgents()
      await vi.waitFor(() => expect(turned).toBeDefined())
      await turned
      expect(focuses(port).map((m) => m.agentId)).not.toContain('a1')
      expect(focuses(port).at(-1)).toEqual({ t: 'focus', agentId: 'a2' })
    } finally { await session.stop() }
  })

  it("viewChanged sends an app's ring at once though a push of the tab was in flight as the view turned", async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { host, state } = appHost()
    state.window = true
    const { session, port } = await greeted(host)
    try {
      // A push of the tab (the dial's refresh) has read its list and not yet sent it.
      const answer = host.listAgentSnapshot!
      let release!: () => void
      const held = new Promise<void>((resolve) => { release = resolve })
      host.listAgentSnapshot = async (opts) => { const out = await answer(opts); await held; return out }
      const inFlight = session.syncAgents(true)
      await settle()
      port.sent.length = 0
      state.appView = true
      const changed = session.viewChanged()
      release()
      await inFlight
      await changed
      expect(listFrames(port).filter((m) => m.t === 'agents.end').at(-1)).toEqual({ t: 'agents.end', total: 3, tab: '', view: 'machine' })
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('viewChanged with the list unchanged sends no list twice', async () => {
    const { host, state } = appHost()
    state.window = true
    const { session, port } = await greeted(host)
    try {
      state.appView = true
      await session.viewChanged()
      port.sent.length = 0
      await session.viewChanged()
      expect(port.types()).not.toContain('agents.begin')
    } finally { await session.stop() }
  })

  it('viewChanged on a dial without appFilter, or one not connected, sends nothing', async () => {
    const without = appHost()
    without.state.window = true
    const old = await greeted(without.host, false)
    try {
      old.port.sent.length = 0
      without.state.appView = true
      without.state.focus = { machineId: 'mac-local', agentId: 'a2' }
      await old.session.viewChanged()
      expect(viewFrames(old.port)).toEqual([])
    } finally { await old.session.stop() }
    const { host, state } = appHost()
    state.window = true
    const { session, port } = await greeted(host)
    try {
      await port.close('unplugged')
      port.sent.length = 0
      state.appView = true
      await session.viewChanged()
      expect(viewFrames(port)).toEqual([])
    } finally { await session.stop() }
  })

  it("a window focus off the ring of a dial on an app's ring does not move it", async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { host, state } = appHost()
    state.window = state.appView = true
    const { session, port } = await greeted(host)
    try {
      // Past the 750 ms after the landing on g1, in which the dial's report of another agent is dropped.
      vi.advanceTimersByTime(751)
      port.say({ t: 'focus', agentId: 'g2' })   // a hand put the dial on g2
      await vi.waitFor(() => expect(host.markSeen).toHaveBeenCalled())
      port.sent.length = 0
      await session.followApp('mac-local', 'a2')
      expect(focuses(port)).toEqual([])
      expect(port.types()).not.toContain('agents.begin')
      // The record still names g2.
      await session.followLocal('g2', 'prompt')
      expect(focuses(port)).toEqual([])
      await session.followLocal('g3', 'prompt')
      expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'g3' }])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a window focus on that ring moves the dial', async () => {
    const { host, state } = appHost()
    state.window = state.appView = true
    const { session, port } = await greeted(host)
    try {
      port.sent.length = 0
      await session.followApp('mac-local', 'g3')
      expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'g3' }])
    } finally { await session.stop() }
  })

  it("a dial plugged in while on an app's ring is not turned to the window's agent", async () => {
    const { host, state } = appHost()
    state.window = state.appView = true
    state.focus = { machineId: 'mac-local', agentId: 'a2' }
    const { session, port } = await greeted(host)
    try {
      await settle()
      // Landed on its ring's first agent, never the window's.
      expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'g1' }])
    } finally { await session.stop() }
  })

  it('a prompt for an agent the dial has not been sent yet still moves it', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { host, state } = appHost()
    const { session, port } = await greeted(host)
    try {
      vi.advanceTimersByTime(1_100)
      port.sent.length = 0
      state.rings.ghostty.push(row('g4', 'ghostty'))
      await session.followLocal('g4', 'prompt')
      const end = port.types().indexOf('agents.end')
      expect(end).toBeGreaterThanOrEqual(0)
      expect(port.sent.findIndex((m) => m.t === 'focus' && m.agentId === 'g4')).toBeGreaterThan(end)
    } finally { await session.stop(); vi.useRealTimers() }
  })

  it('a pick the host answers tabs sends nothing itself', async () => {
    const pickApp = vi.fn((): AppPick => 'tabs')
    const { host, state } = appHost({ pickApp })
    state.window = state.appView = true
    const { session, port } = await greeted(host)
    try {
      port.sent.length = 0
      port.say({ t: 'app.pick', app: 'harness' })
      await vi.waitFor(() => expect(pickApp).toHaveBeenCalledWith('harness'))
      await settle()
      expect(listFrames(port)).toEqual([])
    } finally { await session.stop() }
  })

  it('a tapped notice whose pick answers tabs opens the agent', async () => {
    const pickApp = vi.fn((): AppPick => 'tabs')
    const { host, state } = appHost({ pickApp, appOf: () => 'harness', openAgent: vi.fn() })
    state.window = state.appView = true
    const { session, port } = await greeted(host)
    try {
      port.sent.length = 0
      port.say({ t: 'agent.open', agentId: 'a1' })
      await vi.waitFor(() => expect(host.openAgent).toHaveBeenCalledWith('a1', undefined))
      await settle()
      expect(pickApp.mock.calls).toEqual([['harness', 'notice']])
      expect(listFrames(port)).toEqual([])
    } finally { await session.stop() }
  })

  it("dictation on an app's ring goes to the agent on the dial's face", async () => {
    const { host, state } = appHost({ transcribe: async () => transcription('run the tests') })
    state.window = state.appView = true
    state.focus = { machineId: 'mac-local', agentId: 'a2' }
    state.rings.ghostty[1] = row('g2', 'ghostty', 'sv')
    const { session, port } = await greeted(host)
    try {
      speak(port, 'g2', 'u1')
      await vi.waitFor(() => expect(voiceAnswered(port)).toBe(true))
      expect(vi.mocked(host.sendTurn).mock.calls).toEqual([['g2', 'run the tests', undefined, TELL]])
      expect(port.sent.find((m) => m.t === 'voice.transcript')).toMatchObject({ uploadId: 'u1', agentId: 'g2' })
    } finally { await session.stop() }
  })

  it("dictation to an agent there that takes no voice is refused in its app's name, and nothing goes to the window's agent", async () => {
    const transcribe = vi.fn(async () => transcription('run the tests'))
    const { host, state } = appHost({ transcribe })
    state.window = state.appView = true
    state.focus = { machineId: 'mac-local', agentId: 'a2' }
    const { session, port } = await greeted(host)
    try {
      speak(port, 'g1', 'u1')
      await vi.waitFor(() => expect(voiceAnswered(port)).toBe(true))
      expect(port.sent.find((m) => m.t === 'voice.error' || m.t === 'voice.transcript')).toEqual({ t: 'voice.error', uploadId: 'u1',
        message: 'This agent is in Ghostty. Type your reply in Ghostty.' })
      expect(transcribe).not.toHaveBeenCalled()
      expect(host.sendTurn).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })

  it("on the tab, and for a dial without appFilter beside an app's ring, dictation goes to the window's focused agent", async () => {
    for (const appFilter of [true, false]) {
      const { host, state } = appHost()
      state.window = true
      state.appView = !appFilter
      state.focus = { machineId: 'mac-local', agentId: 'a2' }
      const { session, port } = await greeted(host, appFilter)
      try {
        speak(port, 'a1', 'u1')
        await vi.waitFor(() => expect(voiceAnswered(port)).toBe(true))
        expect(vi.mocked(host.sendTurn).mock.calls.map(([id]) => id), `appFilter ${appFilter}`).toEqual(['a2'])
      } finally { await session.stop() }
    }
  })

  // Orca's ring is pushed again in its tab order (spec 2026-11-16-dial-orca-focus-order): the reorder relies on this.
  it('the shown app\'s ring sent again in another order: the dial is told its agent again, its echo starts no rest, and the host hears no other agent', async () => {
    const swipeEnded = vi.fn()
    const dialShows = vi.fn<NonNullable<CableHost['dialShows']>>()
    const { host, state } = appHost({ swipeSwitches: () => true, swipeEnded, dialShows })
    const { session, port } = await greeted(host, true, ECHOING)
    // Faked after the greeting, as `resting` does: vi.waitFor is not used while a rest is pending.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      // Past the 750 ms after the landing on g1, in which the dial's report of another agent is dropped.
      await vi.advanceTimersByTimeAsync(751)
      port.say({ t: 'focus', agentId: 'g2' })
      await vi.advanceTimersByTimeAsync(SWIPE_REST_MS)
      expect(swipeEnded.mock.calls).toEqual([['g2', 'rest', { apps: true }, expect.objectContaining({ say: expect.any(Function) })]])
      const pushedAt = port.sent.length
      state.rings.ghostty = [row('g3', 'ghostty'), row('g1', 'ghostty'), row('g2', 'ghostty')]
      await session.syncAgents(true)
      const since = port.sent.slice(pushedAt)
      expect(since.filter((m) => m.t === 'agent').map((m) => m.id)).toEqual(['g3', 'g1', 'g2'])
      expect(since.filter((m) => m.t === 'focus').map((m) => m.agentId)).toEqual(['g2'])
      expect(since.findIndex((m) => m.t === 'focus')).toBeGreaterThan(since.findIndex((m) => m.t === 'agents.end'))
      port.say({ t: 'focus', agentId: 'g2' })
      await vi.advanceTimersByTimeAsync(SWIPE_REST_MS)
      expect(swipeEnded).toHaveBeenCalledTimes(1)
      // The landing's g1, then the hand's g2: the reorder and its echo told the host no other agent.
      expect(dialShows.mock.calls.map(([, agent]) => agent)).toEqual([{ name: 'g1', app: 'Ghostty' }, { name: 'g2', app: 'Ghostty' }])
    } finally { vi.useRealTimers(); await session.stop() }
  })

  describe('a Harness Pro hello (docs/plans/2026-11-20-pro-app-data-daemon-design.md)', () => {
    async function pro(host: CableHost) {
      const c = await connect(host)
      c.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', ...PRO })
      await vi.waitFor(() => expect(c.port.types()).toContain('notif.replace'))
      return c
    }

    // `sent` and `seqs` are parallel: a spec that reads seqs by index clears both.
    const clear = (port: LoopbackPort) => { port.sent.length = 0; port.seqs.length = 0 }
    const swarmsFrames = (port: LoopbackPort) => port.sent.filter((m) => m.t === 'swarms')

    it("the window's swarms stay on a Pro on an app's ring: a view flip pushes none, a new tab still does", async () => {
      vi.useFakeTimers({ toFake: ['Date', 'performance'] })
      const { host, state, asked } = appHost()
      state.window = true
      const { session, port } = await pro(host)
      try {
        clear(port)
        vi.advanceTimersByTime(100)
        state.appView = true
        await session.viewChanged()
        expect(swarmsFrames(port)).toEqual([])
        const frames = listFrames(port)
        expect(frames[0]).toMatchObject({ t: 'apps', shown: 'ghostty' })
        expect(frames.filter((m) => m.t === 'agent').map((m) => m.id)).toEqual(['g1', 'g2', 'g3'])
        expect(frames.at(-1)).toEqual({ t: 'agents.end', total: 3, tab: '', view: 'machine' })
        expect(asked.every((opts) => opts?.apps === true)).toBe(true)

        state.swarms = [...state.swarms, { id: 't2', name: 'Two', agents: 0, panes: 1 }]
        await session.syncSwarms()
        expect(swarmsFrames(port)).toHaveLength(1)
        expect(swarmsFrames(port)[0]).toMatchObject({ selected: 't1', items: [{ id: 't1' }, { id: 't2' }] })

        clear(port)
        state.appView = false
        await session.viewChanged()
        expect(swarmsFrames(port)).toEqual([])
      } finally { await session.stop(); vi.useRealTimers() }
    })

    it("a Pro asks every other read as itself on an app's ring: only its swarms are the window's", async () => {
      const { session, spies } = await asking(true, true, PRO)
      try {
        const { listSwarms, ...asks } = spies
        askedAs(asks, true)
        expect(listSwarms.mock.calls.length).toBeGreaterThan(0)
        for (const call of listSwarms.mock.calls) expect(call.at(-1)).toEqual({})
      } finally { await session.stop() }
    })

    describe("an agent's recaps after it leaves the ring and comes back", () => {
      const recaps = (over: Partial<CableHost> = {}) =>
        appHost({ recentSummaries: async (id) => [{ recap: `${id} shipped`, text: `${id} shipped` }], ...over })
      const restores = (port: LoopbackPort, from = 0) =>
        port.sent.slice(from).filter((m) => m.t === 'summary' && m.restore).map((m) => m.agentId)

      it('are restored again: the Pro dropped them with its tile', async () => {
        // Diego 2026-12-07: a Pro on the Claude app's page; the front app went to Orca and back, and "ga" showed "z z z".
        const { host, state } = recaps()
        const { session, port } = await pro(host)
        try {
          await vi.waitFor(() => expect(restores(port)).toEqual(['g1', 'g2', 'g3']))
          state.shown = 'vscode'
          port.say({ t: 'agents.refresh' })
          await vi.waitFor(() => expect(restores(port)).toEqual(['g1', 'g2', 'g3', 'v1', 'v2']))
          state.shown = 'ghostty'
          port.say({ t: 'agents.refresh' })
          await vi.waitFor(() => expect(restores(port)).toEqual(['g1', 'g2', 'g3', 'v1', 'v2', 'g1', 'g2', 'g3']))
        } finally { await session.stop() }
      })

      it('are history: restore, no tier, and no notice, question or Needs you said again', async () => {
        const { host, state } = recaps({ listUnread: () => [{ agentId: 'g1', machineId: 'mac-local', question: false, text: 'g1 shipped' }] })
        const { session, port } = await pro(host)
        try {
          await vi.waitFor(() => expect(restores(port)).toEqual(['g1', 'g2', 'g3']))
          state.shown = 'vscode'
          port.say({ t: 'agents.refresh' })
          await vi.waitFor(() => expect(restores(port)).toEqual(['g1', 'g2', 'g3', 'v1', 'v2']))
          const backAt = port.sent.length
          state.shown = 'ghostty'
          port.say({ t: 'agents.refresh' })
          await vi.waitFor(() => expect(restores(port, backAt)).toEqual(['g1', 'g2', 'g3']))
          const back = port.sent.slice(backAt)
          for (const m of back.filter((f) => f.t === 'summary')) {
            expect(Object.keys(m).sort()).toEqual(['agentId', 'recap', 'restore', 't', 'text'])
            expect(m.restore).toBe(true)
          }
          for (const t of ['notif.replace', 'question', 'needs', 'needs.text', 'toast', 'turn.started', 'turn.done']) {
            expect(back.map((m) => m.t)).not.toContain(t)
          }
        } finally { await session.stop() }
      })

      it('are restored once while it stays: not on each push or tick', async () => {
        const { host, state } = recaps()
        const { session, port } = await pro(host)
        try {
          await vi.waitFor(() => expect(restores(port)).toEqual(['g1', 'g2', 'g3']))
          port.say({ t: 'agents.refresh' })
          port.say({ t: 'agents.refresh' })
          await session.syncAgents()
          await session.syncAgents(true)
          // g4's restore walks after those pushes' walks: when it lands, a second g1 would have.
          state.rings.ghostty.push(row('g4', 'ghostty'))
          port.say({ t: 'agents.refresh' })
          await vi.waitFor(() => expect(restores(port)).toContain('g4'))
          expect(restores(port)).toEqual(['g1', 'g2', 'g3', 'g4'])
        } finally { await session.stop() }
      })

      it('are restored once when it leaves and comes back while its read is out', async () => {
        let release!: () => void
        const held = new Promise<void>((r) => { release = r })
        let reading = false
        const { host, state } = recaps({
          recentSummaries: async (id) => {
            // g4's history is a slow cloud read: the front app goes to VS Code and back while it is out.
            if (id === 'g4') { reading = true; await held }
            return [{ recap: `${id} shipped`, text: `${id} shipped` }]
          },
        })
        const { session, port } = await pro(host)
        try {
          await vi.waitFor(() => expect(restores(port)).toEqual(['g1', 'g2', 'g3']))
          state.rings.ghostty.push(row('g4', 'ghostty'))
          port.say({ t: 'agents.refresh' })
          await vi.waitFor(() => expect(reading).toBe(true))
          let backAt = 0
          for (const shown of ['vscode', 'ghostty']) {
            state.shown = shown
            backAt = port.sent.length
            port.say({ t: 'agents.refresh' })
            await vi.waitFor(() => expect(port.sent.slice(backAt).map((m) => m.t)).toContain('agents.end'))
          }
          release()
          // The walk that read g4 sends it no more: the return's walk restores the ring, g4 in it, once.
          await vi.waitFor(() => expect(restores(port)).toEqual(['g1', 'g2', 'g3', 'g1', 'g2', 'g3', 'g4']))
          await settle()
          expect(restores(port)).toEqual(['g1', 'g2', 'g3', 'g1', 'g2', 'g3', 'g4'])
          const back = port.sent.slice(backAt)
          expect(back.findIndex((m) => m.t === 'agents.end')).toBeLessThan(back.findIndex((m) => m.t === 'summary' && m.agentId === 'g4'))
        } finally { await session.stop() }
      })
    })

    it('the welcome names apps.switch, question.tier, resync and ask, twelve names in all', async () => {
      const { host } = appHost({
        form: async () => ({ ok: false, active: false, error: 'test' }),
        visit: async () => ({ ok: false, active: false, error: 'test' }),
        selectPassage: async () => ({ ok: false, error: 'test' }),
        answerReviewed: async () => ({ ok: false, error: 'test' }),
        playerLibrary: async () => [],
      })
      const { session, port } = await pro(host)
      try {
        const features = port.sent.find((m) => m.t === 'welcome')?.features as string[]
        expect(features).toEqual(['voice.draft', 'agents.refresh', 'player.library', 'resync', 'ask', 'form', 'selection', 'visit', 'question.review', 'apps.switch', 'question.tier', 'settings'])
        // Past sixteen the firmware reads none of them (cable_features.c returns 0).
        expect(features.length).toBeLessThanOrEqual(16)
      } finally { await session.stop() }
    })

    it('every apps frame to a Pro carries seq, one more than the frame before', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'performance'] })
      const { host, state } = appHost()
      const { session, port } = await pro(host)
      try {
        vi.advanceTimersByTime(1_100)
        state.rings.vscode = [row('v1', 'vscode', 'sf')]
        await session.syncAgents()
        const at = port.sent.flatMap((m, i) => (m.t === 'apps' ? [i] : []))
        expect(at.length).toBeGreaterThanOrEqual(2)
        for (const i of at) {
          expect(typeof port.seqs[i]).toBe('number')
          expect(port.seqs[i]).toBe(port.seqs[i - 1]! + 1)
        }
      } finally { await session.stop(); vi.useRealTimers() }
    })

    it('resync resends apps before the ring', async () => {
      const { host } = appHost()
      const { session, port } = await pro(host)
      try {
        clear(port)
        port.say({ t: 'resync' })
        await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
        const apps = port.sent.findIndex((m) => m.t === 'apps')
        expect(port.sent[apps]).toMatchObject({ shown: 'ghostty' })
        expect(apps).toBeLessThan(port.types().indexOf('agents.begin'))
      } finally { await session.stop() }
    })

    it("app.pick of another app turns a Pro's ring", async () => {
      const { host, pickApp } = appHost()
      const { session, port } = await pro(host)
      try {
        clear(port)
        port.say({ t: 'app.pick', app: 'vscode' })
        await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
        expect(pickApp.mock.calls).toEqual([['vscode']])
        const frames = listFrames(port)
        expect(frames[0]).toMatchObject({ t: 'apps', shown: 'vscode' })
        expect(frames.filter((m) => m.t === 'agent').map((m) => m.id)).toEqual(['v1', 'v2'])
        expect(frames.at(-1)).toEqual({ t: 'agents.end', total: 2, tab: '', view: 'machine' })
      } finally { await session.stop() }
    })

    // The attach landed the record on g1, which VS Code's ring does not hold.
    it("app.pick of another app moves a Pro's record to the new ring's first row, and the host hears it", async () => {
      const dialShows = vi.fn<NonNullable<CableHost['dialShows']>>()
      const pickLanded = vi.fn()
      const { host } = appHost({ dialShows, pickLanded })
      const { session, port } = await pro(host)
      try {
        await vi.waitFor(() => expect(dialShows.mock.calls.at(-1)).toEqual([session, { name: 'g1', app: 'Ghostty' }, 'g1']))
        port.say({ t: 'app.pick', app: 'vscode' })
        await vi.waitFor(() => expect(pickLanded).toHaveBeenCalled())
        expect(session.focusRecorded()).toBe('v1')
        expect(dialShows.mock.calls.at(-1)).toEqual([session, { name: 'v1', app: 'VS Code' }, 'v1'])
      } finally { await session.stop() }
    })

    it("a tap on a Harness agent on an app's ring asks for the window's tab, then opens it", async () => {
      const openAgent = vi.fn(async () => {})
      const { host, state, pickApp } = appHost({ openAgent })
      state.window = state.appView = true
      state.rings.harness = [row('h1', 'harness', 'svfa')]
      const { session, port } = await pro(host)
      try {
        port.say({ t: 'agent.open', agentId: 'h1' })
        await vi.waitFor(() => expect(openAgent).toHaveBeenCalledWith('h1', undefined))
        expect(pickApp).toHaveBeenCalledWith('harness', 'notice')
        expect(pickApp.mock.invocationCallOrder[0]).toBeLessThan(openAgent.mock.invocationCallOrder[0]!)
      } finally { await session.stop() }
    })

    it("scroll from a Pro reaches the host as the round dial's does", async () => {
      const { host } = appHost()
      const { session, port } = await pro(host)
      try {
        port.say({ t: 'scroll', phase: 'down', dy: 0 })
        port.say({ t: 'scroll', phase: 'move', dy: 12 })
        port.say({ t: 'scroll', phase: 'up', dy: 3, v: -1800 })
        await vi.waitFor(() => expect(host.scrolled).toHaveBeenCalledTimes(3))
        expect(host.scrolled).toHaveBeenNthCalledWith(1, 'down', 0, 0)
        expect(host.scrolled).toHaveBeenNthCalledWith(2, 'move', 12, 0)
        expect(host.scrolled).toHaveBeenNthCalledWith(3, 'up', 3, -1800)
      } finally { await session.stop() }
    })

    // docs/plans/2026-11-30-pro-app-swipe-design.md §2. The attach landed the record on g1.
    describe('its agent.open is its move', () => {
      const FAILED = { ok: false as const, line: { kind: 'not_opened' as const, app: 'harness' } }
      type Opened = Awaited<ReturnType<CableHost['openAgent']>>
      /** An open, or a read, that lasts until the test settles it. */
      function heldOpen() {
        let release!: (result: Opened) => void
        const result = new Promise<Opened>((resolve) => { release = resolve })
        return { result, release }
      }
      const moving = (over: Partial<CableHost>) => {
        vi.useFakeTimers({ toFake: ['Date', 'performance'] })
        onTestFinished(() => { vi.useRealTimers() })
        return appHost(over)
      }
      /** The `focus` frames sent so far, once a list went for a rename of `id` a push gap later. */
      async function afterRename(session: CableSession, port: LoopbackPort, state: ReturnType<typeof appHost>['state'], id: string) {
        vi.advanceTimersByTime(1_100)
        state.rings.ghostty = state.rings.ghostty.map((a) => a.id === id ? { ...a, name: 'renamed' } : a)
        const mark = port.sent.length
        await session.syncAgents()
        expect(port.types().slice(mark)).toContain('agents.end')
        return focuses(port)
      }

      it.each<[string, Opened]>([['failing', FAILED], ['superseded', 'superseded']])(
        "an agent.open of an agent it holds is the Pro's move, its open %s", async (_how, result) => {
          const { host, state } = moving({ openAgent: vi.fn(async () => result) })
          const { session, port } = await pro(host)
          try {
            clear(port)
            port.say({ t: 'agent.open', agentId: 'g2' })
            await settle()
            expect(await afterRename(session, port, state, 'g3')).toEqual([{ t: 'focus', agentId: 'g2' }])
            expect(session.focusRecorded()).toBe('g2')
          } finally { await session.stop() }
        })

      it('the host hears the agent at the open, not at its end', async () => {
        const dialShows = vi.fn()
        const { host } = appHost({ dialShows, openAgent: vi.fn(() => heldOpen().result) })
        const { session, port } = await pro(host)
        try {
          port.say({ t: 'agent.open', agentId: 'g2' })
          await vi.waitFor(() => expect(host.openAgent).toHaveBeenCalledTimes(1))
          expect(dialShows.mock.calls.at(-1)).toEqual([session, { name: 'g2', app: 'Ghostty' }, 'g2'])
        } finally { await session.stop() }
      })

      it('a pick after a failed open lands on it', async () => {
        const pickLanded = vi.fn()
        const { host, state } = appHost({ pickLanded })
        state.rings.tmux = [row('t1', 'tmux'), row('g2', 'tmux')]
        const { session, port } = await pro(host)
        try {
          port.say({ t: 'agent.open', agentId: 'g2' })
          await vi.waitFor(() => expect(port.types()).toContain('toast'))
          port.say({ t: 'app.pick', app: 'tmux' })
          await vi.waitFor(() => expect(pickLanded).toHaveBeenCalled())
          expect(pickLanded.mock.calls).toEqual([['tmux', 'g2']])
        } finally { await session.stop() }
      })

      it("on the window's tab, the window's focus of the agent the Pro opened sends no focus back", async () => {
        const { host, state } = appHost()
        state.window = true
        const { session, port } = await pro(host)
        try {
          clear(port)
          port.say({ t: 'agent.open', agentId: 'a2' })
          await vi.waitFor(() => expect(port.types()).toContain('toast'))
          await session.followApp('mac-local', 'a2')
          expect(focuses(port)).toEqual([])
        } finally { await session.stop() }
      })

      it('a local follow of the agent the Pro opened says nothing', async () => {
        const localFollowed = vi.fn()
        const { host } = appHost({ localFollowed, openAgent: vi.fn(() => heldOpen().result) })
        const { session, port } = await pro(host)
        try {
          clear(port)
          port.say({ t: 'agent.open', agentId: 'g2' })
          await vi.waitFor(() => expect(host.openAgent).toHaveBeenCalledTimes(1))
          await session.followLocal('g2', 'tab')
          // Told as shown, which the devices say nothing of for a tab.
          expect(localFollowed.mock.calls).toEqual([['tab', 'shown']])
          expect(focuses(port)).toEqual([])
        } finally { await session.stop() }
      })

      it('an open that ends after the Pro moved on takes nothing back', async () => {
        const g2 = heldOpen()
        const { host, state } = moving({ openAgent: vi.fn((id: string) => id === 'g2' ? g2.result : Promise.resolve(FAILED)) })
        const { session, port } = await pro(host)
        try {
          clear(port)
          port.say({ t: 'agent.open', agentId: 'g2' })
          port.say({ t: 'agent.open', agentId: 'g3' })
          await vi.waitFor(() => expect(port.types()).toContain('toast'))
          g2.release(undefined)
          await settle()
          expect(focuses(port)).toEqual([])
          expect(session.focusRecorded()).toBe('g3')
          expect(await afterRename(session, port, state, 'g1')).toEqual([{ t: 'focus', agentId: 'g3' }])
        } finally { await session.stop() }
      })

      // A local follow that came before the swipe is older than it, wherever it waits: on its own read of the list, or on
      // the list's push before its focus. The Pro drops a focus within 4 s of a touch, so a record such a follow wrote over
      // the swipe's moved the Pro off its agent at a later list.
      it.each([['its read of the list', 1], ['its push of the list', 2]])('a local follow still at %s as the Pro swipes takes nothing back', async (_where, at) => {
        const list = heldOpen()
        const g2 = heldOpen()
        let reads = 0
        const { host, state } = moving({ openAgent: vi.fn(() => g2.result) })
        const read = host.listAgentSnapshot!
        const { session, port } = await pro(host)
        try {
          host.listAgentSnapshot = async (opts) => {
            if (++reads === at) await list.result
            return read(opts)
          }
          clear(port)
          const followed = session.followLocal('g3', 'prompt')
          await vi.waitFor(() => expect(reads).toBe(at))
          port.say({ t: 'agent.open', agentId: 'g2' })
          await vi.waitFor(() => expect(host.openAgent).toHaveBeenCalledTimes(1))
          list.release(undefined)
          await followed
          expect(focuses(port)).toEqual([])
          g2.release(undefined)
          await settle()
          expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'g2' }])
          clear(port)
          expect(await afterRename(session, port, state, 'g1')).toEqual([{ t: 'focus', agentId: 'g2' }])
        } finally { await session.stop() }
      })

      // The machine wheel follows the window, whatever the Pro shows: the swipe ends the follow's record and focus, never
      // its machine. A swipe onto the window's own agent, one whose open fails and one onto an agent outside Harness move
      // no window, so no later follow would bring the wheel.
      it.each([
        ['its turn after another follow', 'g2'], ['its push of the list', 'g3'], ['its push of the list', 'g2'],
        ['its machine', 'g3'], ['its machine', 'g2'],
      ])(
        "the window's follow still at %s as the Pro swipes to %s brings the machine wheel, and takes nothing back", async (where, swiped) => {
          const held = heldOpen()
          let selected = 'mac-local', reads = 0, asked = 0
          const { host } = moving({
            selectedMachine: () => selected,
            selectMachine: async (machineId) => {
              asked++
              if (where === 'its machine') await held.result
              selected = machineId
              return { ok: true }
            },
          })
          const read = host.listAgentSnapshot!
          const { session, port } = await pro(host)
          try {
            host.listAgentSnapshot = async (opts) => {
              if (++reads === 1 && where !== 'its machine') await held.result
              return read(opts)
            }
            clear(port)
            const before = where === 'its turn after another follow' ? session.followApp('mac-local', 'g2') : undefined
            if (before) await vi.waitFor(() => expect(reads).toBe(1))
            const followed = session.followApp('m2', 'g3')
            await vi.waitFor(() => expect(where === 'its machine' ? asked : reads).toBe(1))
            port.say({ t: 'agent.open', agentId: swiped })
            await vi.waitFor(() => expect(host.openAgent).toHaveBeenCalledTimes(1))
            held.release(undefined)
            await Promise.all([before, followed])
            expect(focuses(port)).toEqual(where === 'its machine' ? [{ t: 'focus', agentId: 'g3' }] : [])
            expect(session.focusRecorded()).toBe(swiped)
            expect(port.sent.filter((m) => m.t === 'machine.selected')).toEqual([{ t: 'machine.selected', machineId: 'm2' }])
          } finally { await session.stop() }
        })

      // Only a swipe onto another app's agent rests as the round dial's does: a Harness agent's still opens, as a swipe.
      it("a Pro's swipe onto a Harness agent opens it as a swipe and starts no rest", async () => {
        const swipeSwitches = vi.fn(() => true)
        const { host, state } = appHost({ swipeSwitches, openAgent: vi.fn(async () => {}) })
        state.window = true
        const { session, port } = await pro(host)
        try {
          port.say({ t: 'agent.open', agentId: 'a2', reason: 'swipe' })
          await settle()
          expect(vi.mocked(host.openAgent).mock.calls).toEqual([['a2', undefined, undefined, true]])
          expect(swipeSwitches).not.toHaveBeenCalled()
          expect(session.focusRecorded()).toBe('a2')
        } finally { await session.stop() }
      })

      it("a Pro's swipe is told as its move before its open acts", async () => {
        const recorded: string[] = []
        const { host } = appHost({ turned: () => { recorded.push(session.focusRecorded()) }, openAgent: vi.fn(() => heldOpen().result) })
        const { session, port } = await pro(host)
        try {
          port.say({ t: 'agent.open', agentId: 'g2' })
          await vi.waitFor(() => expect(host.openAgent).toHaveBeenCalledTimes(1))
          expect(recorded).toEqual(['g2'])
        } finally { await session.stop() }
      })

      it('an open not recorded as a move still closes with its focus', async () => {
        const notHeld = appHost({ appOf: () => undefined, openAgent: vi.fn(async () => {}) })
        const c = await pro(notHeld.host)
        try {
          clear(c.port)
          c.port.say({ t: 'agent.open', agentId: 'v1' })
          await vi.waitFor(() => expect(focuses(c.port)).toEqual([{ t: 'focus', agentId: 'v1' }]))
        } finally { await c.session.stop() }
        const g2 = heldOpen()
        const tapped = appHost({ openAgent: vi.fn((id: string) => id === 'g2' ? g2.result : Promise.resolve(FAILED)) })
        const round = await greeted(tapped.host)
        try {
          clear(round.port)
          round.port.say({ t: 'agent.open', agentId: 'g2' })
          round.port.say({ t: 'agent.open', agentId: 'g3' })
          await vi.waitFor(() => expect(round.port.types()).toContain('toast'))
          g2.release(undefined)
          await vi.waitFor(() => expect(focuses(round.port)).toEqual([{ t: 'focus', agentId: 'g2' }]))
        } finally { await round.session.stop() }
      })

      it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
        ['a question that opened by itself', { agentId: 'g2', reason: 'question' }, PRO],
        ['an agent not in its list', { agentId: 'v1' }, PRO],
        ["a round dial's tap", { agentId: 'g2' }, {}],
      ])('%s is no move: the next list re-asserts the record', async (_what, open, hello) => {
        const turned = vi.fn()
        const { host, state } = moving({ turned, appOf: (id) => id === 'v1' ? undefined : 'ghostty' })
        const { session, port } = await greeted(host, true, hello)
        try {
          clear(port)
          port.say({ t: 'agent.open', ...open })
          await vi.waitFor(() => expect(port.types()).toContain('toast'))
          expect(await afterRename(session, port, state, 'g3')).toEqual([{ t: 'focus', agentId: 'g1' }])
          expect(turned).not.toHaveBeenCalled()
        } finally { await session.stop() }
      })

      it('two swipes at once are both its moves: no echo guard is open on a Pro, whatever its firmware', async () => {
        const { host } = appHost({ openAgent: vi.fn(async () => {}) })
        const { session, port } = await greeted(host, true, { ...PRO, ...ECHOING })
        try {
          port.say({ t: 'agent.open', agentId: 'g2' })
          port.say({ t: 'agent.open', agentId: 'g3' })
          await settle()
          expect(session.focusRecorded()).toBe('g3')
        } finally { await session.stop() }
      })
    })
  })

  // The line at the top of LIVE filters what the Pro holds: it holds everybody, and no tap there asks the computer for anything.
  describe('a Pro that holds every agent of every app (appFilter "all")', () => {
    const LINE = [{ id: 'harness', name: 'Tim', count: 2, waiting: 0, working: 0 }, { id: 'codex', name: 'Codex', count: 1, waiting: 0, working: 0 }]
    const TIMS = [{ id: 'a1', machineId: 'm1', name: 'One', engine: 'claude', status: 'idle' as const, lastActivityAt: null }]
    const ROWS = [...TIMS, { id: 'c1', machineId: 'm1', name: 'Notes', engine: 'codex', status: 'working' as const, lastActivityAt: null, app: 'codex', caps: 'sv' }]
    const greeted = async (hello: Record<string, unknown> = {}, all = ROWS) => {
      const now = { who: 'a1,a2,c1' }, asked: unknown[] = [], paged: unknown[] = [], pickApp = vi.fn((): AppPick => 'switched')
      const host = makeHost({
        listAgentSnapshot: async (opts) => { asked.push(opts); return { agents: AGENTS, tab: 't1', total: 2, ...(opts?.everyApp && { apps: { shown: '', apps: LINE, who: now.who } }) } },
        playerLibrary: async (opts) => { paged.push(opts); return opts?.everyApp || all !== ROWS ? all : TIMS },
        pickApp,
      })
      const { session, port } = await connect(host)
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', ...PRO, appFilter: 'all', ...hello })
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      return { session, port, now, asked, paged, pickApp, of: (t: string) => port.sent.filter((m) => m.t === t) }
    }

    it('is sent the line whole, and everybody through its library, each with the app and what may be asked of it there', async () => {
      const { session, asked, paged, of } = await greeted()
      try {
        expect(of('apps')).toEqual([{ t: 'apps', shown: '', apps: LINE }])
        expect((of('player.library').at(-1)!.rows as unknown[])).toEqual([
          { id: 'a1', machineId: 'm1', name: 'One', engine: 'claude', status: 'idle', ageSeconds: -1 },
          { id: 'c1', machineId: 'm1', name: 'Notes', engine: 'codex', status: 'working', ageSeconds: -1, app: 'codex', caps: 'sv' }])
        for (const opts of [...asked, ...paged]) expect(opts).toEqual({ everyApp: true })
        expect(of('welcome')[0]!.features).not.toContain('apps.switch')
      } finally { await session.stop() }
    })

    it('is sent twelve of them a page, and one from before it six', async () => {
      const many = Array.from({ length: 30 }, (_, i) => ({ ...TIMS[0]!, id: `a${i}` }))
      for (const [appFilter, size] of [['all', 12], ['v1', 6]] as const) {
        const { session, port, of } = await greeted({ appFilter }, many)
        try {
          for (const [request, offset] of [[1, 0], [2, 12], [3, 99]] as const) {
            port.say({ t: 'player.library.get', offset, request })
            await vi.waitFor(() => expect(of('player.library').at(-1)).toMatchObject({ request }))
            const { rows, total, offset: at } = of('player.library').at(-1)! as unknown as { rows: Array<{ id: string }>; total: number; offset: number }
            expect([total, at, rows.map(({ id }) => id)]).toEqual([30, Math.min(offset, 30 - size), many.slice(Math.min(offset, 30 - size)).slice(0, size).map(({ id }) => id)])
          }
        } finally { await session.stop() }
      }
    })

    it('hears of the line again as somebody comes or goes, also where the counts stay, and of nothing where nobody does', async () => {
      const { session, now, of } = await greeted()
      try {
        await session.syncAgents()
        expect(of('apps')).toHaveLength(1)
        now.who = 'a1,a2,c9'
        await session.syncAgents()
        expect(of('apps')).toEqual([{ t: 'apps', shown: '', apps: LINE }, { t: 'apps', shown: '', apps: LINE }])
      } finally { await session.stop() }
    })

    it('turns no app on the computer, and none of its reads does: neither a tap that says so nor its lists', async () => {
      const { session, port, pickApp } = await greeted()
      try {
        port.say({ t: 'app.pick', app: 'codex' })
        await settle()
        expect(pickApp).not.toHaveBeenCalled()
        expect(session.wantsApps).toBe(false)
      } finally { await session.stop() }
    })

    it('one from before it asks and is served as ever', async () => {
      const { session, asked, paged, of } = await greeted({ appFilter: 'v1' })
      try {
        for (const opts of asked) expect(opts).toEqual({ apps: true, withHarness: true })
        for (const opts of paged) expect(opts).toBeUndefined()
        expect(of('apps')).toEqual([])
        expect((of('player.library').at(-1)!.rows as object[]).some((row) => 'app' in row)).toBe(false)
      } finally { await session.stop() }
    })
  })

  describe('appCards', () => {
    async function greet(host: CableHost, fields: Record<string, unknown>) {
      const c = await connect(host)
      c.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', appFilter: 'v1', ...fields })
      await vi.waitFor(() => expect(c.port.types()).toContain('notif.replace'))
      return c
    }
    /** The bytes of the first `apps` frame written, as they went down the cable. */
    const appsBytes = (port: LoopbackPort) => {
      const frame = port.frames.find((f) => Buffer.from(f).includes('"t":"apps"'))
      return frame && Buffer.from(frame)
    }
    const encoded = (json: string) => Buffer.from(encodeCableFrame(CableType.Json, Buffer.from(json, 'utf8')))
    // `sent`, `seqs` and `frames` are parallel records of one stream: a spec that clears one clears all.
    const clear = (port: LoopbackPort) => { port.sent.length = 0; port.seqs.length = 0; port.frames.length = 0 }

    it('a dial that says appCards v1 gets working on each row, after waiting', async () => {
      const log = vi.fn()
      const { host, state } = appHost({ log })
      state.working = { ghostty: 2 }
      const { session, port } = await greet(host, { appCards: 'v1' })
      try {
        expect(JSON.stringify(port.sent.find((m) => m.t === 'apps'))).toBe(
          '{"t":"apps","shown":"ghostty","apps":[{"id":"ghostty","name":"Ghostty","count":3,"waiting":0,"working":2},{"id":"vscode","name":"VS Code","count":2,"waiting":1,"working":0}]}')
        expect(log.mock.calls.map(([line]) => line)).toContainEqual(expect.stringMatching(/caps appFilter,appCards$/))
        expect(port.sent.find((m) => m.t === 'welcome')?.features).toEqual(['voice.draft', 'agents.refresh', 'apps.switch', 'settings'])
      } finally { await session.stop() }
    })

    it('an appCards dial is sent five fields a row, in the contract\'s order, whatever else the host\'s entry carries', async () => {
      const { host } = appHost()
      const snapshot = host.listAgentSnapshot!.bind(host)
      // `working` first and a field the wire does not name: the Pro parses fixed fields into fixed buffers.
      host.listAgentSnapshot = async (opts) => {
        const s = await snapshot(opts)
        return s.apps ? { ...s, apps: { ...s.apps, apps: s.apps.apps.map((a) => Object.assign({ working: a.working, rank: 7 }, a)) } } : s
      }
      const { session, port } = await greet(host, { appCards: 'v1' })
      try {
        expect(JSON.stringify(port.sent.find((m) => m.t === 'apps'))).toBe(
          '{"t":"apps","shown":"ghostty","apps":[{"id":"ghostty","name":"Ghostty","count":3,"waiting":0,"working":0},{"id":"vscode","name":"VS Code","count":2,"waiting":1,"working":0}]}')
      } finally { await session.stop() }
    })

    it('without appCards v1 the apps frame is today\'s, byte for byte, though the host counts working', async () => {
      const today = encoded('{"t":"apps","shown":"ghostty","apps":[{"id":"ghostty","name":"Ghostty","count":3,"waiting":0},{"id":"vscode","name":"VS Code","count":2,"waiting":1}]}')
      for (const fields of [{}, { appCards: 'v2' }, { appCards: true }]) {
        const { host, state } = appHost()
        state.working = { ghostty: 2 }
        const { session, port } = await greet(host, fields)
        try {
          expect(appsBytes(port)).toEqual(today)
        } finally { await session.stop() }
      }
      const { session, port } = await greet(appHost().host, { appCards: 'v1', appFilter: undefined })
      try {
        expect(port.types()).not.toContain('apps')
      } finally { await session.stop() }
    })

    it('the tab\'s apps carry working to an appCards dial', async () => {
      const { host, state, cards } = appHost()
      state.window = state.tabApps = true
      state.working = { vscode: 1 }
      const { session, port } = await greet(host, { appCards: 'v1' })
      try {
        const apps = port.sent.find((m) => m.t === 'apps')
        expect(apps).toEqual({ t: 'apps', shown: 'harness', apps: cards().apps })
        expect(apps?.apps).toContainEqual(expect.objectContaining({ id: 'vscode', working: 1 }))
      } finally { await session.stop() }
    })

    it('an appCards dial (the Pro) asks for Harness among the tab\'s apps; a dial without appCards does not (#5087)', async () => {
      for (const [fields, withHarness] of [[{ appCards: 'v1' }, true], [{}, undefined]] as const) {
        const { host, asked } = appHost()
        const { session } = await greet(host, fields)
        try {
          expect(asked.length).toBeGreaterThan(0)
          for (const opts of asked) expect(opts).toEqual({ apps: true, ...(withHarness ? { withHarness } : {}) })
        } finally { await session.stop() }
      }
    })

    it('a Pro and a round dial on one host: a working change alone pushes apps to the Pro only, held to the 1 s gap', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'performance'] })
      const { host, state, cards } = appHost()
      const pro = await greet(host, PRO)
      const round = await greet(host, {})
      try {
        clear(pro.port)
        clear(round.port)
        vi.advanceTimersByTime(1_100)
        state.working.ghostty = 1
        await pro.session.syncAgents()
        await round.session.syncAgents()
        expect(listFrames(pro.port)).toEqual([{ t: 'apps', ...cards() }])
        expect(listFrames(round.port)).toEqual([])

        // Ended inside the gap: held, not lost.
        clear(pro.port)
        vi.advanceTimersByTime(100)
        state.working.ghostty = 0
        await pro.session.syncAgents()
        expect(listFrames(pro.port)).toEqual([])
        vi.advanceTimersByTime(1_000)
        await pro.session.syncAgents()
        const after = listFrames(pro.port)
        expect(after).toHaveLength(1)
        expect(after[0]?.apps).toContainEqual(expect.objectContaining({ id: 'ghostty', working: 0 }))

        await round.session.syncAgents()
        expect(listFrames(round.port)).toEqual([])
      } finally { await pro.session.stop(); await round.session.stop(); vi.useRealTimers() }
    })

    it('appCards is read at each hello and forgotten when the port closes', async () => {
      const { host } = appHost()
      const { session, port } = await greet(host, { appCards: 'v1' })
      try {
        expect(session['appCards']).toBe(true)
        port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', appFilter: 'v1', fw: '1.0.1' })
        await vi.waitFor(() => expect(session['appCards']).toBe(false))
        port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', appFilter: 'v1', fw: '1.0.1', appCards: 'v1' })
        await vi.waitFor(() => expect(session['appCards']).toBe(true))
        await port.close('unplugged')
        expect(session['appCards']).toBe(false)
      } finally { await session.stop() }
    })
  })
})

describe('what the dial cannot do for an agent', () => {
  // a1 is in Orca, heard from its hooks (`s`); a2 is a Harness agent with no window (`sva`); o1 is in Orca, which a tap
  // can bring forward (`sf`).
  // i1 is in iTerm2 and t1 in Terminal, heard from their hooks.
  const CAPS: Record<string, string> = { a1: 's', a2: 'sva', o1: 'sf', i1: 's', t1: 's' }
  const HOSTS: Record<string, string> = { a1: 'orca', a2: 'harness', o1: 'orca', i1: 'iterm', t1: 'terminal-app' }
  const caps = (over: Partial<CableHost> = {}) => makeHost({
    capsOf: (id) => CAPS[id], hostOf: (id) => HOSTS[id], markSeen: vi.fn(), ...over,
  })
  async function greeted(host: CableHost, hello: Record<string, unknown> = {}) {
    const c = await connect(host)
    c.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', ...hello })
    await vi.waitFor(() => expect(c.port.types()).toContain('agents.end'))
    return c
  }
  const speak = (port: LoopbackPort, agentId: string, uploadId: string) => {
    port.say({ t: 'voice.begin', agentId, lang: 'en', sr: 16000, uploadId })
    for (const frame of heardClip()) port.pcm(frame)
  }
  const toasts = (port: LoopbackPort) => port.sent.filter((m) => m.t === 'toast')

  // A permission prompt waiting in Orca, which the dial is shown as a question (services/devices.ts): its app answers it.
  it('a question the dial only shows: no answer, reviewed answer or spoken word for it reaches the host, and none is sent', async () => {
    const answerReviewed = vi.fn<NonNullable<CableHost['answerReviewed']>>(async () => ({ ok: true }))
    const transcribe = vi.fn(async () => transcription('allow it'))
    const host = caps({ answerReviewed, transcribe, canSpeakQuestion: () => true })
    const { session, port } = await greeted(host)
    try {
      const shown = [{ key: 'prompt', q: 'npm test · answer in Orca', options: ['In Orca'] }]
      // a1 is listed in Orca; `gone` is no longer listed, its question still on the dial.
      for (const agentId of ['a1', 'gone']) {
        const id = `${SHOWN_ONLY_PREFIX}${agentId}`
        await session.question(agentId, id, shown)
        const read = () => port.sent.filter((m) => m.t === 'question.state' && m.agentId === agentId)
        port.say({ t: 'question.read', agentId, requestId: 'read-1' })
        await vi.waitFor(() => expect(read()).toHaveLength(1))
        const { token } = read()[0]
        port.say({ t: 'answer', agentId, requestId: id, answers: { prompt: 'In Orca' } })
        port.say({ t: 'answer.reviewed', agentId, requestId: 'send-1', token, choices: [1] })
        port.say({ t: 'voice.begin', agentId, questionToken: token, questionIndex: 0, uploadId: `speech-${agentId}` })
        for (const frame of heardClip()) port.pcm(frame)
        port.say({ t: 'voice.end', uploadId: `speech-${agentId}` })
        await vi.waitFor(() => expect(port.sent.some((m) => m.t === 'voice.error' && m.uploadId === `speech-${agentId}`)).toBe(true))
        await vi.waitFor(() => expect(port.sent.some((m) => m.t === 'answer.receipt' && m.agentId === agentId)).toBe(true))
        expect(port.sent.find((m) => m.t === 'answer.receipt' && m.agentId === agentId)).toMatchObject({ ok: false })
        // Still unanswered, as the app left it.
        port.say({ t: 'question.read', agentId, requestId: 'read-2' })
        await vi.waitFor(() => expect(read()).toHaveLength(2))
        expect(read()[1]).toMatchObject({ ok: true, id, submitted: false })
      }
      expect(port.sent.find((m) => m.t === 'answer.receipt' && m.agentId === 'a1')).toMatchObject({ error: 'Answer it in Orca.' })
      // The plain answer says the same as the reviewed one: no update makes the dial answer it.
      expect(toasts(port)).toEqual([{ t: 'toast', text: 'Answer it in Orca.' }])
      expect(host.answer).not.toHaveBeenCalled()
      expect(answerReviewed).not.toHaveBeenCalled()
      expect(transcribe).not.toHaveBeenCalled()
      expect(host.sendTurn).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })

  // PM 2026-11-25: the dial cannot type into these apps, so it says where to type instead.
  it.each([['a1', 'Orca'], ['i1', 'iTerm2'], ['t1', 'Terminal']])('voice to an observed agent keeps no audio and answers voice.error on voice.end, naming its app (%s in %s)', async (agentId, app) => {
    const { session, port } = await greeted(caps())
    try {
      speak(port, agentId, 'u1')
      await settle()
      expect(session['voice']).toBeNull()
      // Today's firmware drops a voice error before the person lets go: nothing is said at voice.begin.
      expect(port.types()).not.toContain('voice.error')
      port.say({ t: 'voice.end', uploadId: 'u1' })
      await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'voice.error', uploadId: 'u1',
        message: `This agent is in ${app}. Type your reply in ${app}.` }))
    } finally { await session.stop() }
  })

  it('no transcription request is made for it', async () => {
    const transcribe = vi.fn(async () => transcription('fix the login screen'))
    const route = vi.fn()
    const host = caps({ transcribe, route })
    const { session, port } = await greeted(host)
    try {
      speak(port, 'a1', 'u1')
      port.say({ t: 'voice.end', uploadId: 'u1' })
      await vi.waitFor(() => expect(port.types()).toContain('voice.error'))
      expect(transcribe).not.toHaveBeenCalled()
      expect(route).not.toHaveBeenCalled()
      expect(host.sendTurn).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })

  // U10: Cursor's own agent takes no words; its host says why in its own sentence instead of "comes in an update".
  it('voice to an agent whose host has a sentence of its own answers that sentence on voice.end, with no transcription', async () => {
    const transcribe = vi.fn(async () => transcription('fix the login screen'))
    const host = caps({ transcribe,
      voiceRefusal: (id) => (id === 'a1' ? "Voice can't reach Cursor's agent. Type in Cursor." : undefined) })
    const { session, port } = await greeted(host)
    try {
      speak(port, 'a1', 'u1')
      port.say({ t: 'voice.end', uploadId: 'u1' })
      await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'voice.error', uploadId: 'u1',
        message: "Voice can't reach Cursor's agent. Type in Cursor." }))
      expect(transcribe).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })

  // A Claude Code session with `v` whose plugin or mod is not there yet: its host's sentence stops the words at the start.
  it("dictation to an agent with voice whose host refuses it is refused in the host's words", async () => {
    const transcribe = vi.fn(async () => transcription('run the tests'))
    const host = caps({ transcribe, voiceRefusal: (id) => (id === 'a2' ? 'Restart Claude Code for voice.' : undefined) })
    const { session, port } = await greeted(host)
    try {
      speak(port, 'a2', 'u1')
      port.say({ t: 'voice.end', uploadId: 'u1' })
      await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'voice.error', uploadId: 'u1',
        message: 'Restart Claude Code for voice.' }))
      expect(transcribe).not.toHaveBeenCalled()
      expect(host.sendTurn).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })

  it('a question voice at such an agent is not refused', async () => {
    const transcribe = vi.fn(async () => transcription('Only the parser, please.'))
    const host = caps({ transcribe, canSpeakQuestion: () => true,
      voiceRefusal: (id) => (id === 'a2' ? 'Restart Claude Code for voice.' : undefined) })
    const { session, port } = await greeted(host)
    try {
      await session.question('a2', 'q-speak', [{ key: 'scope', q: 'Which scope?', options: ['File', 'Project'], multi: false, canText: true }])
      port.say({ t: 'question.read', agentId: 'a2', requestId: 'read' })
      await vi.waitFor(() => expect(port.types()).toContain('question.state'))
      const { token } = port.sent.find((m) => m.t === 'question.state')!
      port.say({ t: 'voice.begin', agentId: 'a2', questionToken: token, questionIndex: 0, uploadId: 'speech-q' })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end', uploadId: 'speech-q' })
      await vi.waitFor(() => expect(port.types()).toContain('voice.question'))
      expect(transcribe).toHaveBeenCalled()
      expect(port.sent.some((m) => m.t === 'voice.error' && m.message === 'Restart Claude Code for voice.')).toBe(false)
    } finally { await session.stop() }
  })

  it('words that name no agent are routed only among the agents the dial may talk to', async () => {
    const route = vi.fn(async () => ({ agentId: 'a2', confidence: 0.9, reason: 'name matched' }))
    const host = caps({ route })
    const { session, port } = await greeted(host)
    try {
      port.say({ t: 'voice.begin', lang: 'en', sr: 16000, uploadId: 'u3' })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end', uploadId: 'u3' })
      await vi.waitFor(() => expect(host.sendTurn).toHaveBeenCalledWith('a2', 'fix the login screen', undefined, TELL))
      // a1 runs in Orca: its id and name are never weighed, and the router sends what it weighs to the backend.
      expect(route).toHaveBeenCalledWith('fix the login screen', [AGENTS[1]])
    } finally { await session.stop() }
  })

  it('words that name no agent are routed only among Harness agents, though one outside Harness takes voice', async () => {
    const route = vi.fn(async () => ({ agentId: 'a2', confidence: 0.9, reason: 'name matched' }))
    const host = caps({ route, capsOf: (id) => ({ ...CAPS, a1: 'svf' })[id] })
    const { session, port } = await greeted(host)
    try {
      port.say({ t: 'voice.begin', lang: 'en', sr: 16000, uploadId: 'u3' })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end', uploadId: 'u3' })
      await vi.waitFor(() => expect(host.sendTurn).toHaveBeenCalledWith('a2', 'fix the login screen', undefined, TELL))
      expect(route).toHaveBeenCalledWith('fix the login screen', [AGENTS[1]])
    } finally { await session.stop() }
  })

  it('words that name no agent leave nothing of an agent outside Harness to the router or the backend', async () => {
    const sessions = () => [
      { agentId: 'h1', registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude', sessionId: 's-h1' },
      { agentId: 'h2', registeredAt: 2, active: true, terminalAvailable: true, engine: 'codex', sessionId: 's-h2' },
    ] as unknown as RegisteredSession[]
    const lines: string[] = []
    const sendTurn = vi.fn()
    const host = new DaemonCableHost({
      sessions, displayName: (s) => s.agentId, machineName: () => 'this-mac', machineId: () => 'mac-local', computerId: () => 'abc',
      sendTurn, stopTurn: vi.fn(), answer: vi.fn(), recent: () => [], recentAsks: () => [], log: (line) => { lines.push(line) },
    })
    // In Orca with its terminal's handle, so the dial may talk to it: `svf`.
    const outside: HostAgent = { id: 'outside-7f3c', engine: 'claude', sessionId: 's-o', name: 'secret-folder', host: 'orca', app: 'orca',
      state: 'idle', lastActivityAt: 0, lastAnswer: 'the secret last answer', unseenDone: false }
    host.setRegistry(new HostRegistry([host.harness, { id: 'observed', list: () => [outside],
      capabilities: () => ({ status: true, voice: true, focus: true, answer: false }) }]))
    vi.spyOn(host, 'transcribe').mockResolvedValue(transcription('fix the login screen'))
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'agents.end', total: 3, tab: '', view: 'machine' }))
      vi.spyOn(console, 'log').mockImplementation((line) => { lines.push(String(line)) })
      router.routed.length = 0
      router.ranked.length = 0
      port.say({ t: 'voice.begin', lang: 'en', sr: 16000, uploadId: 'u1' })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end', uploadId: 'u1' })
      await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledWith('h2', 'fix the login screen'))
      expect(router.ranked).toHaveLength(1)
      // Everything the router weighed, the backend's request, the router's log lines and the dial's own.
      const left = JSON.stringify([router.routed, router.ranked, lines.filter((line) => /voice|rout/.test(line))])
      expect(left).toContain('h1')
      for (const secret of [outside.id, outside.name, outside.lastAnswer!]) expect(left).not.toContain(secret)
    } finally { vi.restoreAllMocks(); await session.stop() }
  })

  it('an agent outside Harness whose entry drops while the window decides still reaches neither the router nor the backend', async () => {
    const sessions = () => [
      { agentId: 'h1', registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude', sessionId: 's-h1' },
      { agentId: 'h2', registeredAt: 2, active: true, terminalAvailable: true, engine: 'codex', sessionId: 's-h2' },
    ] as unknown as RegisteredSession[]
    const sendTurn = vi.fn()
    let listed = true
    const host = new DaemonCableHost({
      sessions, displayName: (s) => s.agentId, machineName: () => 'this-mac', machineId: () => 'mac-local', computerId: () => 'abc',
      sendTurn, stopTurn: vi.fn(), answer: vi.fn(), recent: () => [], recentAsks: () => [], log: () => {},
      // The window takes the words and leaves them to this computer; meanwhile the outside session ends.
      routeInWindow: async () => { listed = false; return { t: 'unavailable' } },
    })
    const outside: HostAgent = { id: 'outside-7f3c', engine: 'claude', sessionId: 's-o', name: 'secret-folder', host: 'orca', app: 'orca',
      state: 'idle', lastActivityAt: 0, unseenDone: false }
    host.setRegistry(new HostRegistry([host.harness, { id: 'observed', list: () => listed ? [outside] : [],
      capabilities: () => ({ status: true, voice: true, focus: true, answer: false }) }]))
    vi.spyOn(host, 'transcribe').mockResolvedValue(transcription('fix the login screen'))
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'agents.end', total: 3, tab: '', view: 'machine' }))
      router.routed.length = 0
      router.ranked.length = 0
      port.say({ t: 'voice.begin', lang: 'en', sr: 16000, uploadId: 'u1' })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end', uploadId: 'u1' })
      await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledWith('h2', 'fix the login screen'))
      const left = JSON.stringify([router.routed, router.ranked])
      expect(left).toContain('h1')
      for (const secret of [outside.id, outside.name]) expect(left).not.toContain(secret)
    } finally { vi.restoreAllMocks(); await session.stop() }
  })

  it.each([['a bare void', () => undefined], ['a sync { ok: true }', () => ({ ok: true as const })]])(
    'voice to a harness agent works as today (%s)', async (_, sent) => {
      const host = caps({ sendTurn: vi.fn(sent) })
      const { session, port } = await greeted(host)
      try {
        speak(port, 'a2', 'u2')
        port.say({ t: 'voice.end', uploadId: 'u2' })
        await vi.waitFor(() => expect(port.types()).toContain('voice.transcript'))
        expect(host.sendTurn).toHaveBeenCalledWith('a2', 'fix the login screen', undefined, TELL)
        expect(port.types()).not.toContain('voice.error')
      } finally { await session.stop() }
    })

  it("another app's refusal is shown in its words, and the log says only which app refused", async () => {
    const lines: string[] = []
    const sendTurn = vi.fn(async (id: string): Promise<SendOutcome> =>
      ({ ok: false, message: `${id === 'a1' ? 'secret-folder' : 'Device firmware voice'} did not answer.` }))
    const { session, port } = await greeted(caps({ capsOf: (id) => ({ ...CAPS, a1: 'svf' })[id], sendTurn, log: (line) => { lines.push(line) } }))
    try {
      speak(port, 'a1', 'u1')
      port.say({ t: 'voice.end', uploadId: 'u1' })
      await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'voice.error', uploadId: 'u1',
        message: 'secret-folder did not answer.' }))
      expect(lines).toContain('cable: voice → error (refused in Orca)')
      expect(lines.filter((line) => line.includes('secret-folder'))).toEqual([])
      // A Harness agent's refusal is logged in the words the dial shows, as before.
      speak(port, 'a2', 'u2')
      port.say({ t: 'voice.end', uploadId: 'u2' })
      await vi.waitFor(() => expect(lines).toContain('cable: voice → error "Device firmware voice did not answer."'))
    } finally { await session.stop() }
  })

  // A window that opens, or an entry that drops, while the words are on their way leaves the list without the agent.
  it("an outside agent's refusal is not logged in its words when the list no longer holds it once the refusal comes", async () => {
    const lines: string[] = []
    let listed = true
    const sendTurn = vi.fn(async (): Promise<SendOutcome> => { listed = false; return { ok: false, message: 'secret-session did not answer.' } })
    const { session, port } = await greeted(caps({ capsOf: (id) => ({ ...CAPS, a1: 'svf' })[id],
      hostOf: (id) => listed ? HOSTS[id] : undefined, sendTurn, log: (line) => { lines.push(line) } }))
    try {
      speak(port, 'a1', 'u1')
      port.say({ t: 'voice.end', uploadId: 'u1' })
      await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'voice.error', uploadId: 'u1',
        message: 'secret-session did not answer.' }))
      expect(lines).toContain('cable: voice → error (refused in Orca)')
      expect(lines.filter((line) => line.includes('secret-session'))).toEqual([])
    } finally { await session.stop() }
  })

  it('voice waits for an async sendTurn, and shows its message when it refuses', async () => {
    let outcome!: (o: SendOutcome) => void
    const sendTurn = vi.fn((): Promise<SendOutcome> => new Promise((resolve) => { outcome = resolve }))
    const { session, port } = await greeted(caps({ sendTurn }))
    try {
      speak(port, 'a2', 'u1')
      port.say({ t: 'voice.end', uploadId: 'u1' })
      await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledWith('a2', 'fix the login screen', undefined, TELL))
      await settle()
      expect(port.types()).not.toContain('voice.error')
      expect(port.types()).not.toContain('voice.transcript')
      outcome({ ok: false, message: 'Device firmware voice did not answer.' })
      await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'voice.error', uploadId: 'u1',
        message: 'Device firmware voice did not answer.' }))
      // A refusal with no sentence of its own says today's.
      sendTurn.mockImplementation(async () => ({ ok: false }))
      speak(port, 'a2', 'u2')
      port.say({ t: 'voice.end', uploadId: 'u2' })
      await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'voice.error', uploadId: 'u2',
        message: 'Could not reach that harness. Check its connection and try again.' }))
      sendTurn.mockImplementation(async () => ({ ok: true }))
      speak(port, 'a2', 'u3')
      port.say({ t: 'voice.end', uploadId: 'u3' })
      await vi.waitFor(() => expect(port.sent).toContainEqual(expect.objectContaining({ t: 'voice.transcript', uploadId: 'u3' })))
    } finally { await session.stop() }
  })

  it("a reviewed draft's send shows the host's message when it refuses", async () => {
    const sendTurn = vi.fn(async (): Promise<SendOutcome> => ({ ok: false, message: 'Device firmware voice did not answer.' }))
    const { session, port } = await greeted(caps({ sendTurn }))
    try {
      port.say({ t: 'voice.begin', agentId: 'a2', lang: 'en', sr: 16000, uploadId: 'u1' })
      for (const frame of heardClip()) port.pcm(frame)
      port.say({ t: 'voice.end', uploadId: 'u1', review: true })
      await vi.waitFor(() => expect(port.types()).toContain('voice.draft'))
      const draft = port.sent.find((m) => m.t === 'voice.draft')!
      port.say({ t: 'draft.command', draftId: draft.id, revision: draft.revision, requestId: 'r1', op: 'send' })
      await vi.waitFor(() => expect(port.sent).toContainEqual(expect.objectContaining({ t: 'draft.state', requestId: 'r1',
        error: 'Device firmware voice did not answer.' })))
    } finally { await session.stop() }
  })

  // The dial only shows a waiting prompt (docs/specs/2026-11-13-device-claude-orca.md): an answer for an agent outside
  // Harness, whatever its id, never reaches the host, so nothing on the dial can approve a command.
  it('an answer with an approval\'s id for an agent outside Harness toasts and never reaches the host', async () => {
    const host = caps()
    const { session, port } = await greeted(host)
    try {
      port.say({ t: 'answer', agentId: 'a1', requestId: 'approval:r1', answers: { approval: 'Allow' } })
      await vi.waitFor(() => expect(toasts(port)).toEqual([{ t: 'toast',
        text: 'Answer it in Orca.' }]))
      expect(host.answer).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })

  it('a failed open is toasted; a void open says nothing', async () => {
    const openAgent = vi.fn(async (id: string) => id === 'a1' ? { ok: false as const, line: { kind: 'not_opened' as const, app: 'orca' } } : undefined)
    const { session, port } = await greeted(caps({ openAgent }))
    try {
      port.say({ t: 'agent.open', agentId: 'a2' })
      await vi.waitFor(() => expect(openAgent).toHaveBeenCalledWith('a2', undefined))
      await settle()
      expect(toasts(port)).toEqual([])
      port.say({ t: 'agent.open', agentId: 'a1' })
      await vi.waitFor(() => expect(toasts(port)).toEqual([{ t: 'toast', text: 'Orca did not open it.' }]))
    } finally { await session.stop() }
  })

  // No window moves for an agent in another app, so no window's focus brings the dial along: the tap's open does.
  it('a tap that opens an agent in another app moves the dial to it; a failed open or a question screen does not', async () => {
    let opened = true
    const openAgent = vi.fn(async (_id: string, reason?: string) =>
      reason || opened ? undefined : { ok: false as const, line: { kind: 'not_opened' as const, app: 'orca' } })
    const { session, port } = await greeted(caps({ openAgent }))
    const focuses = () => port.sent.filter((m) => m.t === 'focus')
    try {
      port.sent.length = 0
      port.say({ t: 'agent.open', agentId: 'o1', reason: 'question' })
      port.say({ t: 'agent.open', agentId: 'a2' })
      await vi.waitFor(() => expect(openAgent).toHaveBeenCalledTimes(2))
      await settle()
      expect(focuses()).toEqual([])
      port.say({ t: 'agent.open', agentId: 'o1' })
      await vi.waitFor(() => expect(focuses()).toEqual([{ t: 'focus', agentId: 'o1' }]))
      opened = false
      port.sent.length = 0
      port.say({ t: 'agent.open', agentId: 'o1' })
      await vi.waitFor(() => expect(toasts(port)).toEqual([{ t: 'toast', text: 'Orca did not open it.' }]))
      expect(focuses()).toEqual([])
    } finally { await session.stop() }
  })

  // A later tap replaced this one during its wait (eval I13, PM 2026-11-24, answer C): the later tap says what it did.
  it('an open the host answers superseded shows no toast and moves no face', async () => {
    const openAgent = vi.fn(async () => 'superseded' as const)
    const { session, port } = await greeted(caps({ openAgent }))
    try {
      port.sent.length = 0
      port.say({ t: 'agent.open', agentId: 'o1' })
      await vi.waitFor(() => expect(openAgent).toHaveBeenCalledWith('o1', undefined))
      await settle()
      expect(toasts(port)).toEqual([])
      expect(port.sent.filter((m) => m.t === 'focus')).toEqual([])
    } finally { await session.stop() }
  })

  it('turn.send with a rejecting host does not throw', async () => {
    const lines: string[] = []
    const sendTurn = vi.fn(async () => { throw new Error('gone') })
    const { session, port } = await greeted(caps({ sendTurn, log: (line) => lines.push(line) }))
    try {
      port.say({ t: 'turn.send', agentId: 'a2', text: 'hi' })
      await vi.waitFor(() => expect(lines).toContain('cable: turn.send → failed · Error'))
      port.say({ t: 'turn.send', agentId: 'a2', text: 'again' })
      await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2))
    } finally { await session.stop() }
  })

  // #5598: the router refused them (B's agent, with the fleet failing), and the dial was told nothing: words, a Stop or
  // an answer read as sent. The router's refusal is told as its agent not answering, or not stopped (#6216).
  it('a refused turn.send, turn.stop or answer is told as a toast naming its agent; one taken is not', async () => {
    const sendTurn = vi.fn((): SendOutcome => ({ ok: false, machine: 'office-imac', reason: 'unreachable' }))
    const stopTurn = vi.fn(() => false)
    const answer = vi.fn(() => false)
    const { session, port } = await greeted(caps({ sendTurn, stopTurn, answer }))
    try {
      await session.question('a2', 'q1', [{ key: 'k', q: 'Ship?', options: ['yes', 'no'] }])
      port.say({ t: 'turn.send', agentId: 'a2', text: 'hi' })
      await vi.waitFor(() => expect(toasts(port)).toHaveLength(1))
      port.say({ t: 'turn.stop', agentId: 'a2' })
      await vi.waitFor(() => expect(toasts(port)).toHaveLength(2))
      port.say({ t: 'answer', agentId: 'a2', requestId: 'q1', answers: { k: 'yes' } })
      await vi.waitFor(() => expect(toasts(port)).toHaveLength(3))
      expect(toasts(port)).toEqual(['Not sent: Device firm… did not answer.', "Device firm… didn't stop.", 'Not sent: Device firm… did not answer.'].map((text) => ({ t: 'toast', text })))
      sendTurn.mockReturnValue({ ok: true }); stopTurn.mockReturnValue(true); answer.mockReturnValue(true)
      port.say({ t: 'turn.send', agentId: 'a2', text: 'hi' })
      port.say({ t: 'turn.stop', agentId: 'a2' })
      port.say({ t: 'answer', agentId: 'a2', requestId: 'q1', answers: { k: 'yes' } })
      await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(2))
      await settle()
      expect(toasts(port)).toHaveLength(3)
    } finally { await session.stop() }
  })

  // A router that asked the core again whose agent it is answers later (fleetRouter.ts placeLocal): refused, told all the
  // same.
  it('a turn.stop or answer the router refuses later is told as a toast too', async () => {
    const stopTurn = vi.fn(async () => false)
    const answer = vi.fn(async () => false)
    const { session, port } = await greeted(caps({ stopTurn, answer }))
    try {
      await session.question('a2', 'q1', [{ key: 'k', q: 'Ship?', options: ['yes', 'no'] }])
      port.say({ t: 'turn.stop', agentId: 'a2' })
      await vi.waitFor(() => expect(toasts(port)).toHaveLength(1))
      port.say({ t: 'answer', agentId: 'a2', requestId: 'q1', answers: { k: 'yes' } })
      await vi.waitFor(() => expect(toasts(port)).toHaveLength(2))
      expect(toasts(port)).toEqual(["Device firm… didn't stop.", 'Not sent: Device firm… did not answer.'].map((text) => ({ t: 'toast', text })))
    } finally { await session.stop() }
  })

  // #6216: a Stop answers once the core saw the turn end, or not, up to about 6 s later.
  it('a turn.stop under way holds no other press, and one that fails is told once, by the last press', async () => {
    const answers: Array<(stopped: boolean) => void> = [], lines: string[] = []
    const stopTurn = vi.fn((): Promise<boolean> => new Promise((done) => answers.push(done)))
    const sendTurn = vi.fn((): SendOutcome => ({ ok: true }))
    const { session, port } = await greeted(caps({ stopTurn, sendTurn, log: (line) => lines.push(line) }))
    const press = async (times: number) => {
      const from = answers.length
      for (let i = 0; i < times; i++) port.say({ t: 'turn.stop', agentId: 'a2' })
      await vi.waitFor(() => expect(answers).toHaveLength(from + times))
      return answers.slice(from)
    }
    try {
      const failed = await press(2)
      port.say({ t: 'turn.send', agentId: 'a2', text: 'hi' })
      await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce())
      expect(toasts(port)).toEqual([])
      for (const answer of failed) answer(false)
      await vi.waitFor(() => expect(toasts(port)).toEqual([{ t: 'toast', text: "Device firm… didn't stop." }]))
      // The next press is a fresh one. One that stops the turn has the last word, whichever answers first.
      const [first, second] = await press(2)
      second!(true); await settle(); first!(false); await settle()
      expect(toasts(port)).toHaveLength(1)
      // A Stop whose way there broke did not stop it.
      stopTurn.mockRejectedValueOnce(new Error('the core went away'))
      port.say({ t: 'turn.stop', agentId: 'a2' })
      await vi.waitFor(() => expect(toasts(port)).toHaveLength(2))
      expect(lines).toContain('cable: turn.stop → failed · Error')
    } finally { await session.stop() }
  })

  // A question Codex queued while it works (#5520), or the next held in its place, is answered by the same frames as
  // any: on another machine the router refuses, it fails by name too, and is answered again once that machine is back.
  it.each<[string, string, (session: CableSession) => Promise<void>]>([
    ['queued', 'qu_1', async () => {}],
    ['held in the place of the one queued before it', 'qu_2', (session) =>
      session.hold('a2', 'qu_2', [{ key: 'k', q: 'Ship today?', options: ['yes', 'no'] }], true)],
  ])('a question %s, its answer refused, is told by name and answered again', async (_, id, next) => {
    const unavailable = 'That machine is unavailable. Check its connection.'
    const answerReviewed = vi.fn<NonNullable<CableHost['answerReviewed']>>(async () =>
      ({ ok: false, error: unavailable, unsent: true }))
    const answer = vi.fn(() => false)
    const { session, port } = await greeted(caps({ answerReviewed, answer }))
    try {
      await session.question('a2', 'qu_1', [{ key: 'k', q: 'Ship?', options: ['yes', 'no'] }])
      await next(session)
      port.say({ t: 'question.read', agentId: 'a2', requestId: 'read-1' })
      await vi.waitFor(() => expect(port.types()).toContain('question.state'))
      const { token } = port.sent.find((m) => m.t === 'question.state')!
      expect(port.sent.find((m) => m.t === 'question.state')).toMatchObject({ ok: true, id })
      const submit = { t: 'answer.reviewed', agentId: 'a2', requestId: 'send-1', token, choices: [1] }
      port.say(submit)
      await vi.waitFor(() => expect(port.types()).toContain('answer.receipt'))
      expect(port.sent.filter((m) => m.t === 'answer.receipt')).toEqual([
        { t: 'answer.receipt', agentId: 'a2', token, requestId: 'send-1', ok: false, error: unavailable }])
      port.say({ t: 'answer', agentId: 'a2', requestId: id, answers: { k: 'yes' } })
      await vi.waitFor(() => expect(toasts(port)).toEqual([
        { t: 'toast', text: 'Not sent: Device firm… did not answer.' }]))
      answerReviewed.mockResolvedValue({ ok: true, pending: true })
      port.say(submit)
      await vi.waitFor(() => expect(port.types().filter((t) => t === 'answer.receipt')).toHaveLength(2))
      expect(port.sent.filter((m) => m.t === 'answer.receipt').at(-1)).toMatchObject({ ok: true, pending: true })
      expect(answerReviewed.mock.calls.map(([sent]) => sent.requestId)).toEqual([id, id])
    } finally { await session.stop() }
  })

  // #5598 review: the pane delivery's own outcomes are not the router's refusal. Its `unknown` may have put the words in
  // the pane already, and "Not sent" there would have them said twice (paneDelivery.ts sendTold).
  it('a turn.send the pane delivery answers is not told as the router\'s refusal; the router\'s still is', async () => {
    const sendTurn = vi.fn(async (): Promise<SendOutcome> => ({ ok: false, message: 'a2 did not answer.' }))
    const { session, port } = await greeted(caps({ sendTurn }))
    try {
      port.say({ t: 'turn.send', agentId: 'a2', text: 'hi' })
      await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1))
      await settle()
      expect(toasts(port)).toEqual([])
      sendTurn.mockResolvedValue({ ok: false, machine: 'office-imac', reason: 'unreachable' })
      port.say({ t: 'turn.send', agentId: 'a2', text: 'hi' })
      await vi.waitFor(() => expect(toasts(port)).toEqual([{ t: 'toast', text: 'Not sent: Device firm… did not answer.' }]))
    } finally { await session.stop() }
  })

  // #5598 review: a host that cannot describe the agent (the fleet off) left the toast with no name, "Not sent:  did not
  // answer.". The ring the dial holds names it; an agent it does not hold is refused by the app.
  it('a refusal for an agent the host cannot describe names it from the dial\'s ring, else says the app refused it', async () => {
    const stopTurn = vi.fn(() => false)
    const { session, port } = await greeted(caps({ stopTurn, describe: () => undefined }))
    try {
      port.say({ t: 'turn.stop', agentId: 'a2' })
      await vi.waitFor(() => expect(toasts(port)).toHaveLength(1))
      port.say({ t: 'turn.stop', agentId: 'unlisted' })
      await vi.waitFor(() => expect(toasts(port)).toHaveLength(2))
      expect(toasts(port)).toEqual([
        { t: 'toast', text: "Device firm… didn't stop." },
        { t: 'toast', text: 'Not sent: Tim refused it.' },
      ])
    } finally { await session.stop() }
  })

  // #5598 review: whether its agent is outside Harness was read once the words came back, so one that left the list
  // while its source refused them was told the router's refusal. Decided before the words go, as voice's is.
  it('a turn.send to an agent outside Harness that leaves the list meanwhile is not told as the router\'s refusal', async () => {
    let listed = true
    let refuse: (sent: SendOutcome) => void = () => {}
    const sendTurn = vi.fn(() => new Promise<SendOutcome>((resolve) => { refuse = resolve }))
    const { session, port } = await greeted(caps({ sendTurn, hostOf: (id) => (listed ? HOSTS[id] : undefined) }))
    try {
      port.say({ t: 'turn.send', agentId: 'a1', text: 'hi' })
      await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1))
      listed = false
      refuse({ ok: false, reason: 'a1 did not answer.' })
      await settle()
      expect(toasts(port)).toEqual([])
    } finally { await session.stop() }
  })

  // #5598 review: on a window's tab the host names no app for any agent (hostOf), yet the dial may still hold an
  // outside agent from the machine list, whose send answers with its own reason. Asked of the host, it is not the
  // router's.
  it('a turn.send to an outside agent with no app named on a window\'s tab is not told as the router\'s refusal',
    async () => {
      const sendTurn = vi.fn((): SendOutcome => ({ ok: false, machine: 'studio', reason: 'it runs outside Harness' }))
      const { session, port } = await greeted(caps({ sendTurn, hostOf: () => undefined, runsOutside: () => true }))
      try {
        port.say({ t: 'turn.send', agentId: 'a2', text: 'hi' })
        await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1))
        await settle()
        expect(toasts(port)).toEqual([])
      } finally { await session.stop() }
    })

  it('focus without f sends no toast, does not call host.focus, and marks the agent seen', async () => {
    const host = caps()
    const { session, port } = await greeted(host)
    try {
      port.sent.length = 0
      port.say({ t: 'focus', agentId: 'a1' })
      port.say({ t: 'focus', agentId: 'a2' })
      await vi.waitFor(() => expect(host.markSeen).toHaveBeenCalledTimes(2))
      expect(host.markSeen).toHaveBeenNthCalledWith(1, 'a1', { apps: false })
      expect(host.markSeen).toHaveBeenNthCalledWith(2, 'a2', { apps: false })
      await settle()
      expect(host.focus).not.toHaveBeenCalled()
      expect(toasts(port)).toEqual([])
    } finally { await session.stop() }
  })

  it('focus without f is still where the dial is: the next list push does not turn it back', async () => {
    let agents = AGENTS
    const host = caps({ listAgents: async () => agents })
    const { session, port } = await greeted(host)
    try {
      await session.focusAgent('a2')
      port.say({ t: 'focus', agentId: 'a1' })
      await vi.waitFor(() => expect(host.markSeen).toHaveBeenCalledWith('a1', { apps: false }))
      port.sent.length = 0
      agents = [...AGENTS, { id: 'a3', name: 'Release notes', engine: 'claude' }]
      await session.syncAgents()
      expect(port.sent.filter((m) => m.t === 'focus')).toEqual([{ t: 'focus', agentId: 'a1' }])
      expect(host.focus).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })

  it('answer without a toasts and does not call host.answer', async () => {
    const host = caps()
    const { session, port } = await greeted(host)
    try {
      port.say({ t: 'answer', agentId: 'a1', requestId: 'r1', answers: { q: 'yes' } })
      await vi.waitFor(() => expect(toasts(port)).toEqual([{ t: 'toast',
        text: 'Answer it in Orca.' }]))
      expect(host.answer).not.toHaveBeenCalled()
      port.say({ t: 'answer', agentId: 'a2', requestId: 'r2', answers: { q: 'yes' } })
      await vi.waitFor(() => expect(host.answer).toHaveBeenCalledWith('a2', 'r2', { q: 'yes' }))
    } finally { await session.stop() }
  })

  it('stop and model without v toast and do not reach the host', async () => {
    const host = caps({ listModels: vi.fn(async () => ['opus']) })
    const { session, port } = await greeted(host)
    try {
      port.say({ t: 'turn.stop', agentId: 'a1' })
      await vi.waitFor(() => expect(toasts(port)).toEqual([{ t: 'toast',
        text: 'Stop it in Orca.' }]))
      expect(host.stopTurn).not.toHaveBeenCalled()
      // The picker still gets its answer, empty, so it closes rather than waiting on a spinner.
      port.say({ t: 'models.list', agentId: 'a1', request: 7 })
      await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'models', agentId: 'a1', request: 7, items: [] }))
      expect(toasts(port).at(-1)).toEqual({ t: 'toast', text: 'Change its model in Orca.' })
      expect(host.listModels).not.toHaveBeenCalled()
      port.say({ t: 'turn.stop', agentId: 'a2' })
      await vi.waitFor(() => expect(host.stopTurn).toHaveBeenCalledWith('a2'))
    } finally { await session.stop() }
  })

  it('stop and model toast for an agent outside Harness that takes voice, and do not reach the host', async () => {
    const host = caps({ capsOf: (id) => ({ ...CAPS, a1: 'svf' })[id], listModels: vi.fn(async () => ['opus']) })
    const { session, port } = await greeted(host)
    try {
      port.say({ t: 'turn.stop', agentId: 'a1' })
      await vi.waitFor(() => expect(toasts(port)).toEqual([{ t: 'toast',
        text: 'Stop it in Orca.' }]))
      port.say({ t: 'models.list', agentId: 'a1', request: 7 })
      await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'models', agentId: 'a1', request: 7, items: [] }))
      expect(toasts(port).at(-1)).toEqual({ t: 'toast', text: 'Change its model in Orca.' })
      expect(host.stopTurn).not.toHaveBeenCalled()
      expect(host.listModels).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })

  it('no capsOf (older host) behaves as today', async () => {
    const host = makeHost()
    const { session, port } = await greeted(host)
    try {
      speak(port, 'a1', 'u1')
      port.say({ t: 'voice.end', uploadId: 'u1' })
      await vi.waitFor(() => expect(host.sendTurn).toHaveBeenCalledWith('a1', 'fix the login screen', undefined, TELL))
      port.say({ t: 'focus', agentId: 'a2' })
      await vi.waitFor(() => expect(host.focus).toHaveBeenCalledWith('a2'))
      port.say({ t: 'answer', agentId: 'a1', requestId: 'r1', answers: { q: 'yes' } })
      await vi.waitFor(() => expect(host.answer).toHaveBeenCalledWith('a1', 'r1', { q: 'yes' }))
      expect(port.types()).not.toContain('voice.error')
      expect(toasts(port)).toEqual([])
    } finally { await session.stop() }
  })

  it('focus marks a done harness agent seen', async () => {
    const sessions = () => [
      { agentId: 'h1', registeredAt: 1, active: true, terminalAvailable: true, engine: 'claude', sessionId: 's-h1' },
    ] as unknown as RegisteredSession[]
    const host = new DaemonCableHost({
      sessions, displayName: (s) => s.agentId, machineName: () => 'this-mac', machineId: () => 'mac-local', computerId: () => 'abc',
      sendTurn: vi.fn(), stopTurn: vi.fn(), answer: vi.fn(), recent: () => [], recentAsks: () => [], log: vi.fn(),
    })
    host.setRegistry(new HostRegistry([host.harness]))
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    const { session, port } = await connect(host)
    try {
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'agents.end', total: 1, tab: '', view: 'machine' }))
      // Landed on h1. A turn to it within the next 750 ms would be taken as the landing's echo, not a hand's.
      await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'focus', agentId: 'h1' }))
      vi.advanceTimersByTime(751)
      host.harness.noteCard('h1', 'done')
      expect(host.harness.list()[0]).toMatchObject({ state: 'done', unseenDone: true })
      port.say({ t: 'focus', agentId: 'h1' })
      await vi.waitFor(() => expect(host.harness.list()[0]).toMatchObject({ state: 'done', unseenDone: false }))
      expect(toasts(port)).toEqual([])
    } finally { await session.stop(); vi.useRealTimers() }
  })

  /** a1 and a3 have a pane a rest shows; a2 has none. The clock is faked after the greeting, so it holds only what a turn
   *  starts, and vi.waitFor (which moves a fake clock) is not used while a rest is pending. */
  /** The dial's own teller, which a rest carries so its app can say what only the person can fix (#5345). */
  const TELL = expect.objectContaining({ device: expect.stringMatching(/^dial-/), say: expect.any(Function) })
  async function resting(over: Partial<CableHost> = {}, hello: Record<string, unknown> = {}) {
    const swipeSwitches = vi.fn((id: string) => id === 'a1' || id === 'a3')
    const swipeEnded = vi.fn()
    const c = await greeted(caps({ swipeSwitches, swipeEnded, ...over }), hello)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    return { ...c, swipeSwitches, swipeEnded }
  }

  it("a hand's turn to an agent with a pane rests after 400 ms, once", async () => {
    const { session, port, host, swipeEnded } = await resting()
    try {
      port.say({ t: 'focus', agentId: 'a1' })
      expect(host.markSeen).toHaveBeenCalledWith('a1', { apps: false })
      await vi.advanceTimersByTimeAsync(399)
      expect(swipeEnded).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(swipeEnded.mock.calls).toEqual([['a1', 'rest', { apps: false }, TELL]])
      await vi.advanceTimersByTimeAsync(SWIPE_REST_MS)
      expect(swipeEnded).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers(); await session.stop() }
  })

  // The host brings an agent's app at a rest only on tmux's or herdr's page of a dial that shows apps (spec §4).
  it("restOn passes the dial's own options to swipeSwitches and swipeEnded", async () => {
    for (const appFilter of [true, false]) {
      const { session, port, swipeSwitches, swipeEnded } = await resting({}, appFilter ? { appFilter: 'v1' } : {})
      try {
        port.say({ t: 'focus', agentId: 'a1' })
        await vi.advanceTimersByTimeAsync(100)
        port.say({ t: 'focus', agentId: 'a3' })
        await vi.advanceTimersByTimeAsync(SWIPE_REST_MS)
        const opts = { apps: appFilter }
        expect(swipeSwitches.mock.calls, `appFilter ${appFilter}`).toEqual([['a1', opts], ['a3', opts]])
        expect(swipeEnded.mock.calls, `appFilter ${appFilter}`).toEqual([['a1', 'superseded', opts], ['a3', 'rest', opts, TELL]])
      } finally { vi.useRealTimers(); await session.stop() }
    }
  })

  it('three turns within 400 ms: one rest, for the last agent', async () => {
    const { session, port, swipeEnded } = await resting()
    try {
      port.say({ t: 'focus', agentId: 'a1' })
      await vi.advanceTimersByTimeAsync(150)
      port.say({ t: 'focus', agentId: 'a3' })
      await vi.advanceTimersByTimeAsync(150)
      port.say({ t: 'focus', agentId: 'a1' })
      await vi.advanceTimersByTimeAsync(SWIPE_REST_MS)
      expect(swipeEnded.mock.calls).toEqual([['a1', 'superseded', { apps: false }], ['a3', 'superseded', { apps: false }], ['a1', 'rest', { apps: false }, TELL]])
    } finally { vi.useRealTimers(); await session.stop() }
  })

  it('a turn away before 400 ms runs no rest for the first', async () => {
    const { session, port, swipeEnded } = await resting()
    try {
      port.say({ t: 'focus', agentId: 'a1' })
      await vi.advanceTimersByTimeAsync(100)
      port.say({ t: 'focus', agentId: 'a2' })
      expect(swipeEnded.mock.calls).toEqual([['a1', 'superseded', { apps: false }]])
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(SWIPE_REST_MS)
      expect(swipeEnded).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers(); await session.stop() }
  })

  it('a second turn to the same agent restarts the rest and supersedes nothing', async () => {
    const { session, port, swipeEnded } = await resting()
    try {
      port.say({ t: 'focus', agentId: 'a1' })
      await vi.advanceTimersByTimeAsync(300)
      port.say({ t: 'focus', agentId: 'a1' })
      await vi.advanceTimersByTimeAsync(399)
      expect(swipeEnded).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(swipeEnded.mock.calls).toEqual([['a1', 'rest', { apps: false }, TELL]])
    } finally { vi.useRealTimers(); await session.stop() }
  })

  it('an agent with no pane starts no timer', async () => {
    const { session, port, swipeSwitches, swipeEnded } = await resting()
    try {
      port.say({ t: 'focus', agentId: 'a2' })
      expect(swipeSwitches).toHaveBeenCalledWith('a2', { apps: false })
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(SWIPE_REST_MS)
      expect(swipeEnded).not.toHaveBeenCalled()
    } finally { vi.useRealTimers(); await session.stop() }
  })

  // The host notes the move as the hand makes it, pane or none: a settle of the app in front must not turn the dial back
  // in the 400 ms before a rest, or from an agent no rest shows.
  it("a hand's turn tells the host at once, whatever the agent; a follow's echo does not", async () => {
    const turned = vi.fn()
    const { session, port, swipeEnded } = await resting({ turned }, ECHOING)
    try {
      port.say({ t: 'focus', agentId: 'a1' })
      expect(turned).toHaveBeenCalledTimes(1)
      expect(swipeEnded).not.toHaveBeenCalled()
      port.say({ t: 'focus', agentId: 'a2' })
      expect(turned).toHaveBeenCalledTimes(2)
      await session.followApp('', 'a3')
      port.say({ t: 'focus', agentId: 'a3' })   // the dial's echo of the move
      expect(turned).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers(); await session.stop() }
  })

  // Past the echo's 750 ms but inside the switch's 1 s repaint: the stale tile the dial repaints is not a hand either.
  it("a switch's repaint after its echo timed out does not tell the host", async () => {
    let release!: () => void
    let hold: Promise<void> | undefined
    const turned = vi.fn()
    const { session, port } = await resting({
      turned,
      listAgents: async () => { await hold; return AGENTS },
    })
    try {
      hold = new Promise((resolve) => { release = resolve })
      const following = session.followApp('', 'a3')   // held in its list push: the switch is running
      await vi.advanceTimersByTimeAsync(800)
      port.say({ t: 'focus', agentId: 'a1' })
      expect(turned).not.toHaveBeenCalled()
      release()
      await following
    } finally { vi.useRealTimers(); await session.stop() }
  })

  it('a host without swipeSwitches behaves as today', async () => {
    const { session, port, host } = await resting({ swipeSwitches: undefined, swipeEnded: undefined })
    try {
      port.say({ t: 'focus', agentId: 'a1' })
      port.say({ t: 'focus', agentId: 'a3' })
      expect(host.markSeen).toHaveBeenCalledWith('a1', { apps: false })
      expect(host.focus).toHaveBeenCalledWith('a3')
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers(); await session.stop() }
  })

  it('a focus the echo guard drops starts nothing', async () => {
    const { session, port, swipeSwitches } = await resting({}, ECHOING)
    try {
      await session.followApp('', 'a1')
      port.say({ t: 'focus', agentId: 'a1' })
      expect(swipeSwitches).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
      // The hand's next turn is the dial's own again.
      port.say({ t: 'focus', agentId: 'a3' })
      expect(swipeSwitches.mock.calls).toEqual([['a3', { apps: false }]])
    } finally { vi.useRealTimers(); await session.stop() }
  })

  it('the dial moved by the app before 400 ms: superseded', async () => {
    const { session, port, swipeEnded } = await resting({}, ECHOING)
    try {
      port.say({ t: 'focus', agentId: 'a1' })
      await vi.advanceTimersByTimeAsync(100)
      await session.followApp('', 'a2')
      port.say({ t: 'focus', agentId: 'a2' })   // the dial's echo of the move
      await vi.advanceTimersByTimeAsync(SWIPE_REST_MS)
      expect(swipeEnded.mock.calls).toEqual([['a1', 'superseded', { apps: false }]])
    } finally { vi.useRealTimers(); await session.stop() }
  })

  it('the link dropping, or stop, ends a pending rest', async () => {
    const dropped = await resting()
    try {
      dropped.port.say({ t: 'focus', agentId: 'a1' })
      expect(vi.getTimerCount()).toBe(1)
      await dropped.port.close('unplugged')
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(SWIPE_REST_MS)
      expect(dropped.swipeEnded).not.toHaveBeenCalled()
    } finally { vi.useRealTimers(); await dropped.session.stop() }

    const stopped = await resting()
    try {
      stopped.port.say({ t: 'focus', agentId: 'a1' })
      expect(vi.getTimerCount()).toBe(1)
      // The serial link says it closed only once its stream has: stop ends the rest without waiting for that.
      stopped.port.close = async () => { stopped.port.isOpen = false }
      await stopped.session.stop()
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(SWIPE_REST_MS)
      expect(stopped.swipeEnded).not.toHaveBeenCalled()
    } finally { vi.useRealTimers(); await stopped.session.stop() }
  })

  it('a new port ends a pending rest', async () => {
    const { session, port, swipeEnded } = await resting()
    try {
      port.say({ t: 'focus', agentId: 'a1' })
      expect(vi.getTimerCount()).toBe(1)
      // The port died without a word, and the next tick opens another before the rest is due.
      port.isOpen = false
      vi.setSystemTime(Date.now() + 2_000)
      await session['tick']()
      expect(session['link']).not.toBe(port)
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(SWIPE_REST_MS)
      expect(swipeEnded).not.toHaveBeenCalled()
    } finally { vi.useRealTimers(); await session.stop() }
  })

  it("a host that throws at the rest is the dial's fault", async () => {
    const onFault = vi.fn()
    const { session, port } = await resting({ swipeEnded: () => { throw new Error('orca is gone') }, onFault })
    try {
      port.say({ t: 'focus', agentId: 'a1' })
      await vi.advanceTimersByTimeAsync(SWIPE_REST_MS)
      expect(onFault).toHaveBeenCalledWith(expect.objectContaining({ message: 'orca is gone' }), false)
    } finally { vi.useRealTimers(); await session.stop() }
  })
})

describe("a resting Claude app row's words (docs/plans/2026-11-21-dial-claude-app-wake-send-design.md)", () => {
  const ROOT = '/h/Library/Application Support/Claude/claude-code-sessions'
  const SESSION = '0b7c2f4e-8a1d-4c3b-9e5f-6a7b8c9d0e1f'
  const ROW = observedAgentId('claude', SESSION)
  const BUSY = 'Still opening Fix the build. Try again in a moment.'

  /** The dial greeted on a host whose registry holds the Claude app's real source and wake, on a fake store listing one
   *  session, links that open, an observed source listing nothing and a mod that never polls: a wake stays opening until
   *  the test fires its timer. */
  async function resting() {
    const timers: Array<{ ms: number; run: () => void }> = []
    const opens: string[] = []
    const wake = new AppWake({
      open: async (localId) => { opens.push(localId); return true },
      observed: { list: () => [], onChange: () => () => {}, send: async () => ({ ok: true }), wordsOut: () => () => {} },
      onPoll: () => () => {},
      after: (ms, run) => { timers.push({ ms, run }); return () => {} },
      // The ChatGPT app's: no ChatGPT row here.
      openThread: vi.fn(),
      queue: { send: vi.fn() },
      codexHome: '/eval-codex-home',
      monotonic: () => 0,
      log: () => {},
      count: () => {},
    })
    const source = new ClaudeAppSource({
      store: {
        folders: async () => ({ roots: [ROOT], accounts: [join(ROOT, 'acc')], orgs: [join(ROOT, 'acc', 'org')] }),
        files: async () => {},
        touch: async () => {},
        read: async () => ({ sessions: [{ localId: 'local_8d1f2c3a-4b5e-4f60-9a7b-1c2d3e4f5a6b', sessionId: SESSION,
          cwd: '/work/api', title: 'Fix the build', lastActivityAt: 1 }], parsed: 1, skipped: 0, over: 0, more: false }),
        forget: () => {},
      },
      roots: [{ root: ROOT, watch: [ROOT] }],
      watch: () => () => {},
      after: () => () => {},
      focus: async () => true,
      canShow: () => true,
      show: async () => 'ok',
      canLink: () => true,
      wake,
      rank: () => {},
      monotonic: () => 0,
      log: () => {},
    })
    const host = new DaemonCableHost({
      sessions: () => [], displayName: (s) => s.agentId, machineName: () => 'this-mac', machineId: () => 'mac-local',
      computerId: () => 'abc', sendTurn: vi.fn(), stopTurn: vi.fn(), answer: vi.fn(), recent: () => [], recentAsks: () => [],
      log: () => {},
    })
    host.setRegistry(new HostRegistry([host.harness, source]))
    vi.spyOn(host, 'transcribe').mockResolvedValue(transcription('run the build'))
    const listed = new Promise<void>((resolve) => { source.onChange(resolve) })
    source.start()
    await listed
    const c = await connect(host)
    c.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(c.port.types()).toContain('agents.end'))
    return { ...c, timers, opens }
  }
  const speak = (port: LoopbackPort, uploadId: string) => {
    port.say({ t: 'voice.begin', agentId: ROW, lang: 'en', sr: 16000, uploadId })
    for (const frame of heardClip()) port.pcm(frame)
  }

  it('a resting Claude app row takes voice; words while it opens are refused on the dial in plain words', async () => {
    const { session, port, opens } = await resting()
    try {
      speak(port, 'u1')
      await settle()
      // Taken at voice.begin, as a Harness agent's words are.
      expect(port.types()).not.toContain('voice.error')
      port.say({ t: 'voice.end', uploadId: 'u1' })
      await vi.waitFor(() => expect(opens).toHaveLength(1))
      speak(port, 'u2')
      port.say({ t: 'voice.end', uploadId: 'u2' })
      await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'voice.error', uploadId: 'u2', message: BUSY }))
      // The first words still wait for their session.
      expect(port.sent.some((m) => m.t === 'voice.error' && m.uploadId === 'u1')).toBe(false)
    } finally { vi.restoreAllMocks(); await session.stop() }
  })

  it("30 s with no process: the dial's voice error says it did not open", async () => {
    const { session, port, timers } = await resting()
    try {
      speak(port, 'u1')
      port.say({ t: 'voice.end', uploadId: 'u1' })
      await vi.waitFor(() => expect(timers.map((t) => t.ms)).toContain(30_000))
      timers.find((t) => t.ms === 30_000)!.run()
      await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'voice.error', uploadId: 'u1',
        message: 'Fix the build did not open in Claude. Try again.' }))
    } finally { vi.restoreAllMocks(); await session.stop() }
  })

  it("a voice draft's send while it opens resolves with the wake's refusal", async () => {
    const { session, port, opens } = await resting()
    try {
      speak(port, 'u1')
      port.say({ t: 'voice.end', uploadId: 'u1' })
      await vi.waitFor(() => expect(opens).toHaveLength(1))
      speak(port, 'u2')
      port.say({ t: 'voice.end', uploadId: 'u2', review: true })
      await vi.waitFor(() => expect(port.types()).toContain('voice.draft'))
      const draft = port.sent.find((m) => m.t === 'voice.draft')!
      port.say({ t: 'draft.command', draftId: draft.id, revision: draft.revision, requestId: 'r1', op: 'send' })
      await vi.waitFor(() => expect(port.sent).toContainEqual(expect.objectContaining({ t: 'draft.state', requestId: 'r1',
        error: BUSY })))
    } finally { vi.restoreAllMocks(); await session.stop() }
  })
})

describe("a resting ChatGPT row's words (docs/plans/2026-11-23-dial-chatgpt-voice-resting-design.md)", () => {
  const THREAD = '019a0000-0000-7000-8000-000000000001'
  const ROW = observedAgentId('codex', THREAD)
  const BUSY = 'Still opening Fix the build. Try again in a moment.'

  /** The dial greeted on a host whose registry holds the ChatGPT app's real source and wake, on a fake reader listing
   *  one thread, a link that never answers and a queue that records: a wake stays opening until the test fires its
   *  timer. */
  async function resting() {
    const timers: Array<{ ms: number; run: () => void }> = []
    const opens: string[] = []
    const queued: Array<{ threadId: string; text: string }> = []
    const wake = new AppWake({
      // The Claude app's: no Claude row here.
      open: vi.fn(),
      observed: { list: () => [], onChange: () => () => {}, send: async () => ({ ok: true }), wordsOut: () => () => {} },
      onPoll: () => () => {},
      after: (ms, run) => { timers.push({ ms, run }); return () => {} },
      openThread: (threadId) => { opens.push(threadId); return new Promise<never>(() => {}) },
      queue: { send: async (threadId, text) => { queued.push({ threadId, text }); return { outcome: 'queued' } } },
      codexHome: '/eval-codex-home',
      monotonic: () => 0,
      log: () => {},
      count: () => {},
    })
    const source = new CodexAppSource({
      threads: {
        there: () => true,
        read: async () => ({ ok: true, order: [THREAD], rows: 1, skipped: 0,
          listed: [{ id: THREAD, cwd: '/work/api', name: 'Fix the build', at: 1, inProject: false }] }),
        forget: () => {},
        names: () => new Map(),
      },
      watch: () => () => {},
      after: () => () => {},
      focus: async () => true,
      canShow: () => true,
      show: async () => 'ok',
      canLink: () => true,
      canQueue: () => true,
      inAppHome: true,
      wake,
      rank: () => {},
      monotonic: () => 0,
      log: () => {},
    })
    const host = new DaemonCableHost({
      sessions: () => [], displayName: (s) => s.agentId, machineName: () => 'this-mac', machineId: () => 'mac-local',
      computerId: () => 'abc', sendTurn: vi.fn(), stopTurn: vi.fn(), answer: vi.fn(), recent: () => [], recentAsks: () => [],
      log: () => {},
    })
    host.setRegistry(new HostRegistry([host.harness, source]))
    vi.spyOn(host, 'transcribe').mockResolvedValue(transcription('run the build'))
    const listed = new Promise<void>((resolve) => { source.onChange(resolve) })
    source.start()
    await listed
    const c = await connect(host)
    c.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
    await vi.waitFor(() => expect(c.port.types()).toContain('agents.end'))
    return { ...c, timers, opens, queued }
  }
  const speak = (port: LoopbackPort, uploadId: string) => {
    port.say({ t: 'voice.begin', agentId: ROW, lang: 'en', sr: 16000, uploadId })
    for (const frame of heardClip()) port.pcm(frame)
  }

  it('a resting ChatGPT row takes voice; words while it opens are refused on the dial in plain words', async () => {
    const { session, port, opens, queued } = await resting()
    try {
      speak(port, 'u1')
      await settle()
      // Taken at voice.begin, as a Harness agent's words are.
      expect(port.types()).not.toContain('voice.error')
      port.say({ t: 'voice.end', uploadId: 'u1' })
      await vi.waitFor(() => expect(opens).toEqual([THREAD]))
      speak(port, 'u2')
      port.say({ t: 'voice.end', uploadId: 'u2' })
      await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'voice.error', uploadId: 'u2', message: BUSY }))
      // The first words still wait for their link; neither reached a queue.
      expect(port.sent.some((m) => m.t === 'voice.error' && m.uploadId === 'u1')).toBe(false)
      expect(queued).toEqual([])
    } finally { vi.restoreAllMocks(); await session.stop() }
  })

  it('30 s with the link not answered: the voice error says it did not open in ChatGPT', async () => {
    const { session, port, timers, queued } = await resting()
    try {
      speak(port, 'u1')
      port.say({ t: 'voice.end', uploadId: 'u1' })
      await vi.waitFor(() => expect(timers.map((t) => t.ms)).toContain(30_000))
      timers.find((t) => t.ms === 30_000)!.run()
      await vi.waitFor(() => expect(port.sent).toContainEqual({ t: 'voice.error', uploadId: 'u1',
        message: 'Fix the build did not open in ChatGPT. Try again.' }))
      expect(queued).toEqual([])
    } finally { vi.restoreAllMocks(); await session.stop() }
  })

  it("a voice draft's send while it opens resolves with the wake's refusal", async () => {
    const { session, port, opens } = await resting()
    try {
      speak(port, 'u1')
      port.say({ t: 'voice.end', uploadId: 'u1' })
      await vi.waitFor(() => expect(opens).toEqual([THREAD]))
      speak(port, 'u2')
      port.say({ t: 'voice.end', uploadId: 'u2', review: true })
      await vi.waitFor(() => expect(port.types()).toContain('voice.draft'))
      const draft = port.sent.find((m) => m.t === 'voice.draft')!
      port.say({ t: 'draft.command', draftId: draft.id, revision: draft.revision, requestId: 'r1', op: 'send' })
      await vi.waitFor(() => expect(port.sent).toContainEqual(expect.objectContaining({ t: 'draft.state', requestId: 'r1',
        error: BUSY })))
    } finally { vi.restoreAllMocks(); await session.stop() }
  })
})

describe('a prompt in the app in front', () => {
  const focuses = (port: LoopbackPort) => port.sent.filter((m) => m.t === 'focus')
  async function greeted(over: Partial<CableHost> = {}, hello: Record<string, unknown> = {}) {
    const localFollowed = vi.fn()
    const c = await connect(makeHost({ localFollowed, ...over }))
    c.port.say({ t: 'hello', product: 'harness', mac: 'aa:bb', ...hello })
    await vi.waitFor(() => expect(c.port.types()).toContain('agents.end'))
    c.port.sent.length = 0
    return { ...c, localFollowed }
  }

  it("followLocal moves the dial as the window's follow does: the list first, then the focus", async () => {
    let agents: CableAgent[] = [AGENTS[0]]
    const selectMachine = vi.fn(async () => ({ ok: true as const }))
    const { session, port, localFollowed } = await greeted({ listAgents: async () => agents, selectMachine })
    try {
      // The prompt's agent has just appeared: its tile reaches the dial before the focus that lands on it.
      agents = AGENTS
      await session.followLocal('a2', 'prompt')
      expect(port.types().filter((t) => t === 'agents.end' || t === 'focus')[0]).toBe('agents.end')
      expect(new Set(focuses(port).map((m) => m.agentId))).toEqual(new Set(['a2']))
      expect(localFollowed.mock.calls).toEqual([['prompt', 'moved']])
      // On a ring the dial already holds, the move is one focus.
      port.sent.length = 0
      await session.followLocal('a1', 'prompt')
      expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'a1' }])
      expect(port.types()).not.toContain('agents.begin')
      expect(selectMachine).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })

  it("the move's echo starts no Orca switch", async () => {
    stillClock()
    const swipeSwitches = vi.fn(() => true)
    const markSeen = vi.fn()
    const { session, port, host } = await greeted({ swipeSwitches, swipeEnded: vi.fn(), markSeen }, ECHOING)
    try {
      await session.followLocal('a2', 'prompt')
      port.say({ t: 'focus', agentId: 'a2' })   // the dial's echo of the move
      expect(host.focus).not.toHaveBeenCalled()
      expect(markSeen).not.toHaveBeenCalled()
      expect(swipeSwitches).not.toHaveBeenCalled()
      // The hand's next turn is the dial's own again.
      port.say({ t: 'focus', agentId: 'a1' })
      expect(swipeSwitches.mock.calls).toEqual([['a1', { apps: false }]])
    } finally { await session.stop() }
  })

  it("an agent this dial's list lacks: nothing is sent and the dial's place is kept", async () => {
    let agents = AGENTS
    const { session, port, localFollowed } = await greeted({ listAgents: async () => agents })
    try {
      port.say({ t: 'focus', agentId: 'a1' })   // a hand put the dial on a1
      await session.followLocal('a3', 'prompt')
      expect(localFollowed.mock.calls).toEqual([['prompt', 'no-tile']])
      expect(focuses(port)).toEqual([])
      expect(port.types()).not.toContain('agents.begin')
      // The record still names a1: the next push says a1 again, though a3 now has a tile.
      agents = [...AGENTS, { id: 'a3', name: 'Release notes', engine: 'claude' }]
      await session.syncAgents()
      expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'a1' }])
    } finally { await session.stop() }
  })

  it('an agent the dial already shows: nothing is sent, the list is not read, and the host is told it is shown', async () => {
    const listAgents = vi.fn(async () => AGENTS)
    const { session, port, localFollowed } = await greeted({ listAgents })
    try {
      port.say({ t: 'focus', agentId: 'a1' })   // a hand put the dial on a1
      const reads = listAgents.mock.calls.length
      const following = session.followLocal('a1', 'thread')
      expect(listAgents).toHaveBeenCalledTimes(reads)
      await following
      expect(localFollowed.mock.calls).toEqual([['thread', 'shown']])
      expect(focuses(port)).toEqual([])
    } finally { await session.stop() }
  })

  it('not linked: nothing', async () => {
    const localFollowed = vi.fn()
    const { session, port } = await connect(makeHost({ localFollowed }))
    try {
      // The port is open and the dial has not said hello yet.
      await session.followLocal('a2', 'prompt')
      port.say({ t: 'hello', product: 'harness', mac: 'aa:bb' })
      await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
      await port.close('unplugged')
      await session.followLocal('a2', 'prompt')
      expect(localFollowed).not.toHaveBeenCalled()
      expect(focuses(port)).toEqual([])
    } finally { await session.stop() }
  })

  it('two prompts in a row: the later one wins', async () => {
    const { session, port } = await greeted()
    try {
      await Promise.all([session.followLocal('a1', 'prompt'), session.followLocal('a2', 'prompt')])
      expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'a2' }])
    } finally { await session.stop() }
  })

  /** A list read the test holds out (it can read files for activity times) until `release`. */
  async function heldRead() {
    const rows: CableAgent[] = [...AGENTS, { id: 'a3', name: 'Release notes', engine: 'claude' }]
    const snapshot = { agents: rows, tab: 't1', total: rows.length }
    let hold = false
    let release = () => {}
    const c = await greeted({
      listAgentSnapshot: async () => {
        if (!hold) return snapshot
        hold = false
        return new Promise<typeof snapshot>((resolve) => { release = () => resolve(snapshot) })
      },
    })
    // The move itself, which the window's follow and a local one share.
    const follow = vi.spyOn(c.session as unknown as { follow: (machineId: string, agentId: string) => Promise<void> }, 'follow')
    c.port.say({ t: 'focus', agentId: 'a1' })   // a hand put the dial on a1
    return { ...c, follow, holdNext: () => { hold = true }, release: () => release() }
  }

  it('two prompts whose list reads end out of order: the later one wins', async () => {
    const { session, port, localFollowed, follow, holdNext, release } = await heldRead()
    try {
      holdNext()
      const first = session.followLocal('a2', 'prompt')
      await session.followLocal('a3', 'prompt')
      release()
      await first
      expect(follow.mock.calls).toEqual([['mac-local', 'a3']])
      expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'a3' }])
      expect(localFollowed.mock.calls).toEqual([['prompt', 'moved']])
    } finally { await session.stop() }
  })

  it('a link that drops during the list read moves nothing and counts nothing', async () => {
    const { session, port, localFollowed, follow, holdNext, release } = await heldRead()
    try {
      holdNext()
      const following = session.followLocal('a2', 'prompt')
      await port.close('unplugged')
      release()
      await following
      expect(localFollowed).not.toHaveBeenCalled()
      expect(follow).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })

  it('a later prompt for the agent the dial shows keeps it there, though the earlier read ends after it', async () => {
    const { session, port, localFollowed, follow, holdNext, release } = await heldRead()
    try {
      holdNext()
      const first = session.followLocal('a2', 'prompt')
      await session.followLocal('a1', 'prompt')
      release()
      await first
      expect(follow).not.toHaveBeenCalled()
      expect(focuses(port)).toEqual([])
      expect(localFollowed.mock.calls).toEqual([['prompt', 'shown']])
    } finally { await session.stop() }
  })

  it('followLocal tells the host its cause', async () => {
    const { session, port, localFollowed } = await greeted()
    try {
      await session.followLocal('a2', 'tab')
      expect(localFollowed.mock.calls).toEqual([['tab', 'moved']])
      expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'a2' }])
      localFollowed.mockClear()
      await session.followLocal('a3', 'tab')
      expect(localFollowed.mock.calls).toEqual([['tab', 'no-tile']])
    } finally { await session.stop() }
  })

  it("a later follow of another cause wins over an earlier one's read", async () => {
    const { session, port, localFollowed, follow, holdNext, release } = await heldRead()
    try {
      holdNext()
      const first = session.followLocal('a2', 'prompt')
      await session.followLocal('a3', 'tab')
      release()
      await first
      expect(follow.mock.calls).toEqual([['mac-local', 'a3']])
      expect(focuses(port)).toEqual([{ t: 'focus', agentId: 'a3' }])
      expect(localFollowed.mock.calls).toEqual([['tab', 'moved']])
    } finally { await session.stop() }
  })
})

describe('the agent the dial shows (docs/specs/2026-11-16-orca-device-plugin.md)', () => {
  const RING: CableAgent[] = [{ id: 'o1', name: 'api', host: 'orca' }, { id: 'h1', name: 'web' }, { id: 't1', name: 'docs', host: 'terminal' }]
  const API: DialAgent = { name: 'api', app: 'Orca' }
  const HELLO = { t: 'hello', product: 'harness', mac: 'aa:bb' }

  /** Each agent the host heard, every one from `session`. */
  const heard = (dialShows: Mock, session: CableSession) =>
    dialShows.mock.calls.map(([dial, agent]) => { expect(dial).toBe(session); return agent as DialAgent | null })

  async function greeted(over: Partial<CableHost> = {}, hello: Record<string, unknown> = {}) {
    const dialShows = vi.fn<NonNullable<CableHost['dialShows']>>()
    const c = await connect(makeHost({ dialShows, listAgents: async () => RING, ...over }))
    c.port.say({ ...HELLO, ...hello })
    await vi.waitFor(() => expect(c.port.types()).toContain('agents.end'))
    return { ...c, dialShows, told: () => heard(dialShows, c.session) }
  }

  it("a swipe's focus from the dial reports that agent's name and app", async () => {
    const { session, port, told } = await greeted()
    try {
      port.say({ t: 'focus', agentId: 'o1' })
      expect(told()).toEqual([API])
    } finally { await session.stop() }
  })

  it('focusAgent and followApp report it too', async () => {
    const { session, told } = await greeted()
    try {
      await session.focusAgent('h1')
      expect(told()).toEqual([{ name: 'web', app: 'Tim' }])
      await session.followApp('mac-local', 't1')
      expect(told()).toEqual([{ name: 'web', app: 'Tim' }, { name: 'docs', app: 'Other' }])
    } finally { await session.stop() }
  })

  it("a tapped notice that turns the dial to another app's ring reports its agent", async () => {
    const { session, port, told } = await greeted(appHost({ openAgent: vi.fn() }).host, { appFilter: 'v1' })
    try {
      port.say({ t: 'agent.open', agentId: 'v1' })
      // The landing's g1; none while the tap's record names v1 before VS Code's ring is pushed; then v1.
      await vi.waitFor(() => expect(told()).toEqual([{ name: 'g1', app: 'Ghostty' }, null, { name: 'v1', app: 'VS Code' }]))
    } finally { await session.stop() }
  })

  it("with a window open, a dial that says appFilter reports the app's agent on an app's ring, and the window's back on the tab", async () => {
    const { host, state } = appHost()
    state.window = true
    const { session, port, told } = await greeted(host, { appFilter: 'v1' })
    try {
      port.say({ t: 'focus', agentId: 'a1' })
      expect(told().at(-1)).toEqual({ name: 'Fix login screen', app: 'Tim' })
      state.appView = true
      await session.viewChanged()
      port.say({ t: 'focus', agentId: 'g2' })
      expect(told().at(-1)).toEqual({ name: 'g2', app: 'Ghostty' })
      // A window focus off the ring moves neither the dial nor what is reported.
      const before = told().length
      await session.followApp('mac-local', 'a1')
      expect(told()).toHaveLength(before)
      state.focus = { machineId: 'mac-local', agentId: 'a2' }
      state.appView = false
      await session.viewChanged()
      expect(told().at(-1)).toEqual({ name: 'Device firmware voice', app: 'Tim' })
    } finally { await session.stop() }
  })

  it('an agent with no host is in Harness, and so is a host the table does not know; one in an unknown terminal is in Other', async () => {
    let ring = RING
    const { session, told } = await greeted({ listAgents: async () => ring })
    try {
      await session.focusAgent('h1')
      expect(told().at(-1)).toEqual({ name: 'web', app: 'Tim' })
      // As the dial's own page names it, never as Apple's Terminal.
      await session.focusAgent('t1')
      expect(told().at(-1)).toEqual({ name: 'docs', app: 'Other' })
      // A host is outside text: only the table's own entries name an app, never one every object inherits.
      for (const host of ['nope', 'constructor', '__proto__']) {
        ring = [{ id: 't1', name: host, host }]
        await session.syncAgents(true)
        expect(told().at(-1)).toEqual({ name: host, app: 'Tim' })
      }
    } finally { await session.stop() }
  })

  it('the host hears the shown agent\'s id beside its name and app', async () => {
    const { session, port, dialShows } = await greeted()
    try {
      port.say({ t: 'focus', agentId: 'o1' })
      await session.focusAgent('gone')
      expect(dialShows.mock.calls.map(([, agent, agentId]) => [agent, agentId])).toEqual([[API, 'o1'], [null, null]])
    } finally { await session.stop() }
  })

  it('a move between two agents of one name and app is told, with the new id', async () => {
    const { session, port, dialShows } = await greeted({ listAgents: async () => [RING[0], { ...RING[0], id: 'o2' }] })
    try {
      port.say({ t: 'focus', agentId: 'o1' })
      port.say({ t: 'focus', agentId: 'o2' })
      expect(dialShows.mock.calls.map(([, agent, agentId]) => [agent, agentId])).toEqual([[API, 'o1'], [API, 'o2']])
    } finally { await session.stop() }
  })

  it('a move to an agent the ring does not hold reports none', async () => {
    const { session, port, told } = await greeted()
    try {
      port.say({ t: 'focus', agentId: 'o1' })
      await session.focusAgent('gone')
      expect(told()).toEqual([API, null])
    } finally { await session.stop() }
  })

  it('a ring push that renames the shown agent reports the new name; one that drops it reports none; one that brings it back reports it again', async () => {
    let ring = RING
    const { session, port, told } = await greeted({ listAgents: async () => ring })
    try {
      port.say({ t: 'focus', agentId: 'o1' })
      ring = [{ ...RING[0], name: 'api v2' }, ...RING.slice(1)]
      await session.syncAgents(true)
      expect(told()).toEqual([API, { name: 'api v2', app: 'Orca' }])
      ring = RING.slice(1)
      await session.syncAgents(true)
      expect(told()).toEqual([API, { name: 'api v2', app: 'Orca' }, null])
      ring = RING
      await session.syncAgents(true)
      expect(told()).toEqual([API, { name: 'api v2', app: 'Orca' }, null, API])
    } finally { await session.stop() }
  })

  it('nothing is reported when nothing changed', async () => {
    let ring = RING
    const { session, port, told } = await greeted({ listAgents: async () => ring })
    try {
      port.say({ t: 'focus', agentId: 'o1' })
      port.say({ t: 'focus', agentId: 'o1' })
      await session.syncAgents(true)
      ring = [RING[0], { ...RING[1], name: 'web v2' }, RING[2]]
      await session.syncAgents(true)
      expect(told()).toEqual([API])
    } finally { await session.stop() }
  })

  it('the port closing reports none, once', async () => {
    const { session, port, told } = await greeted()
    try {
      port.say({ t: 'focus', agentId: 'o1' })
      await port.close('unplugged')
      expect(told()).toEqual([API, null])
    } finally { await session.stop() }
    expect(told()).toEqual([API, null])
  })

  it('a ring push still reading its list as the port closes reports nothing after the close', async () => {
    let release: (() => void) | undefined
    const listAgents = vi.fn(async () => RING)
    const { session, port, told } = await greeted({ listAgents })
    try {
      port.say({ t: 'focus', agentId: 'o1' })
      listAgents.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(RING) }))
      const push = session.syncAgents(true)
      await vi.waitFor(() => expect(release).toBeDefined())
      await port.close('unplugged')
      expect(told()).toEqual([API, null])
      release!()
      await push
      expect(told()).toEqual([API, null])
    } finally { await session.stop() }
  })

  it('a session that showed none reports nothing as it closes', async () => {
    const { session, port, dialShows } = await greeted()
    try {
      await port.close('unplugged')
      expect(dialShows).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })

  it('a dial that comes back on its port is reported again once its ring is pushed', async () => {
    const dialShows = vi.fn<NonNullable<CableHost['dialShows']>>()
    const ports: LoopbackPort[] = []
    const session = new CableSession(makeHost({ dialShows, listAgents: async () => RING }), tmpLog(), async (onData, onClosed) => {
      const next = new LoopbackPort(onData, onClosed)
      ports.push(next)
      return next
    })
    session.start()
    try {
      await vi.waitFor(() => expect(ports).toHaveLength(1))
      ports[0].say(HELLO)
      await vi.waitFor(() => expect(ports[0].types()).toContain('agents.end'))
      ports[0].say({ t: 'focus', agentId: 'o1' })
      await ports[0].close('unplugged')
      // The session's tick reopens the port, and the dial greets again.
      await vi.waitFor(() => expect(ports).toHaveLength(2), NEXT_TICKS)
      expect(heard(dialShows, session)).toEqual([API, null])
      ports[1].say(HELLO)
      await vi.waitFor(() => expect(heard(dialShows, session)).toEqual([API, null, API]))
    } finally { await session.stop() }
  })

  it('a host whose dialShows throws: the port still closes, stop() resolves, and onFault hears it', async () => {
    const onFault = vi.fn()
    const { session, port, dialShows } = await greeted({ onFault })
    dialShows.mockImplementation(() => { throw new Error('orca is gone') })
    port.say({ t: 'focus', agentId: 'o1' })
    await expect(session.stop()).resolves.toBeUndefined()
    expect(port.closedWith).toBe('daemon stopping')
    expect(dialShows.mock.calls.map(([, agent]) => agent)).toEqual([API, null])
    expect(onFault.mock.calls).toEqual([
      [expect.objectContaining({ message: 'orca is gone' }), false],
      [expect.objectContaining({ message: 'orca is gone' }), false],
    ])
  })

  it('a host whose dialShows throws on a swipe still hears focus', async () => {
    const { session, port, host, dialShows } = await greeted()
    dialShows.mockImplementation(() => { throw new Error('orca is gone') })
    try {
      port.say({ t: 'focus', agentId: 'o1' })
      expect(dialShows).toHaveBeenCalled()
      expect(host.focus).toHaveBeenCalledWith('o1')
    } finally { await session.stop() }
  })
})

describe('a long recording and its long transcript', () => {
  const HELLO = { t: 'hello', product: 'harness', mac: 'aa:bb' }
  /** 16 kHz mono 16-bit, as both dials record. */
  const SECOND = 32_000

  /** One voice turn as the dial sends it, PCM of zeros in frames of 8,000 bytes, and the answer that carries its uploadId.
   *  A second at least: a shorter one of silence is never transcribed. */
  async function record(port: LoopbackPort, uploadId: string, bytes: number, fields: Record<string, unknown> = { agentId: 'a1' }) {
    port.say({ t: 'voice.begin', uploadId, ...fields })
    const frame = Buffer.alloc(8_000)
    for (let at = 0; at < bytes; at += frame.length) port.pcm(frame.subarray(0, Math.min(frame.length, bytes - at)))
    port.say({ t: 'voice.end' })
    return vi.waitFor(() => {
      const answer = port.sent.find(m => (m.t === 'voice.transcript' || m.t === 'voice.error') && m.uploadId === uploadId)
      expect(answer).toBeDefined()
      return answer!
    })
  }

  /** A session whose transcriber notes the length of each PCM it is handed and answers `words`. */
  async function listening(words: () => string, over: Partial<CableHost> = {}) {
    const lines: string[] = []
    const handed: number[] = []
    const c = await connect(makeHost({
      transcribe: async (pcm) => { handed.push(pcm.length); return transcription(words()) },
      log: (line) => lines.push(line),
      ...over,
    }))
    c.port.say(HELLO); await settle()
    return { ...c, lines, handed }
  }

  const sum = (lengths: number[]) => lengths.reduce((total, length) => total + length, 0)

  // Each recording is uploaded in segments of about 60 s: ten cut while it streams, and the tail at Done.
  it("a recording of 600 s, and one a second past it to the dial's own stop, are transcribed", async () => {
    const { session, port, handed } = await listening(() => 'fix the login screen')
    try {
      expect(await record(port, 'ten', 600 * SECOND)).toMatchObject({ t: 'voice.transcript' })
      expect(await record(port, 'stop', 601 * SECOND)).toMatchObject({ t: 'voice.transcript' })
      expect(handed).toHaveLength(22)
      expect(sum(handed.slice(0, 11))).toBe(600 * SECOND)
      expect(sum(handed.slice(11))).toBe(601 * SECOND)
    } finally { await session.stop() }
  }, 60_000)

  it("a recording of 615 s is transcribed; past it, a stuck dial's is dropped and logged", async () => {
    const { session, port, handed, lines } = await listening(() => 'fix the login screen')
    try {
      expect(await record(port, 'last', 615 * SECOND)).toMatchObject({ t: 'voice.transcript' })
      expect(handed).toHaveLength(11)
      expect(sum(handed)).toBe(615 * SECOND)
      expect(await record(port, 'stuck', 615 * SECOND + 2)).toMatchObject({ t: 'voice.error', message: "Didn't catch that" })
      await settle()
      // `record` sends without yielding, so only the first segment was in flight when the chunk past the cap came: the
      // segments cut after it were still queued, and are dropped with it.
      expect(handed.slice(11)).toEqual([1_919_360])
      expect(lines.filter(l => l === 'cable: voice over the length cap, dropped')).toHaveLength(1)
    } finally { await session.stop() }
  }, 60_000)

  describe('a transcript too long for one frame reaches the dial as voice.transcript without its text, on either route', () => {
    const LONG = `${'word '.repeat(2_000).trim()}.`
    const SENT = { t: 'voice.transcript', routeId: '', agentName: 'Fix login screen', needsConfirm: false }

    it('a named agent', async () => {
      expect(LONG).toHaveLength(10_000)
      const { session, port, host, lines } = await listening(() => LONG)
      try {
        const answer = await record(port, 'named', SECOND)
        expect(host.sendTurn).toHaveBeenCalledOnce()
        expect(host.sendTurn).toHaveBeenCalledWith('a1', LONG, undefined, TELL)
        expect(answer).toEqual({ ...SENT, uploadId: 'named', agentId: 'a1' })
        expect(lines.some(l => l.includes('dropped a voice.transcript'))).toBe(false)
      } finally { await session.stop() }
    })

    it("the window's route", async () => {
      const { session, port, lines } = await listening(() => LONG,
        { routeInWindow: async () => ({ t: 'sent' as const, agentId: 'a2' }) })
      try {
        const answer = await record(port, 'window', SECOND, {})
        expect(answer).toEqual({ ...SENT, uploadId: 'window', agentId: 'a2', agentName: 'Device firmware voice' })
        expect(lines.some(l => l.includes('dropped a voice.transcript'))).toBe(false)
      } finally { await session.stop() }
    })

    it('3,000 characters of three UTF-8 bytes each', async () => {
      const { session, port } = await listening(() => 'ệ'.repeat(3_000))
      try {
        const answer = await record(port, 'accented', SECOND)
        expect(answer).toMatchObject({ t: 'voice.transcript', agentId: 'a1' })
        expect(answer).not.toHaveProperty('text')
      } finally { await session.stop() }
    })

    it('at the margin the text is kept; one character more and it goes', async () => {
      const empty = { t: 'voice.transcript', routeId: '', text: '', agentId: 'a1', agentName: 'Fix login screen', needsConfirm: false }
      const fits = 'a'.repeat(CABLE_MAX_PAYLOAD - 256 - Buffer.byteLength(JSON.stringify(empty), 'utf8'))
      let words = fits
      const { session, port } = await listening(() => words)
      try {
        expect(await record(port, 'margin', SECOND)).toEqual({ ...empty, text: fits, uploadId: 'margin' })
        words = `${fits}a`
        const over = await record(port, 'over', SECOND)
        expect(over).toMatchObject({ t: 'voice.transcript', uploadId: 'over', agentId: 'a1' })
        expect(over).not.toHaveProperty('text')
      } finally { await session.stop() }
    })
  })
})

describe('a long recording is transcribed while the person talks', () => {
  const HELLO = { t: 'hello', product: 'harness', mac: 'aa:bb' }
  /** 16 kHz mono 16-bit, as both dials record. */
  const SECOND = 32_000
  /** A segment of silence: 60 s cut at the start of its last 20 ms frame, the latest of equally quiet ones. */
  const SEGMENT = 1_919_360

  /** PCM in frames of 8,000 bytes of zeros, as the dial streams it; a pause after each lets uploads run meanwhile. A
   *  recording a second at least: a shorter one of silence is never transcribed. */
  async function stream(port: LoopbackPort, bytes: number, { settleEvery = false }: { settleEvery?: boolean } = {}) {
    const frame = Buffer.alloc(8_000)
    for (let at = 0; at < bytes; at += frame.length) {
      port.pcm(frame.subarray(0, Math.min(frame.length, bytes - at)))
      if (settleEvery) await settle()
    }
  }

  const answerTo = (port: LoopbackPort, uploadId: string) => vi.waitFor(() => {
    const answer = port.sent.find(m => (m.t === 'voice.transcript' || m.t === 'voice.error') && m.uploadId === uploadId)
    expect(answer).toBeDefined()
    return answer!
  })

  /** A transcriber that notes each PCM's length and its abort signal, and answers the nth call with `answer(n)`. */
  function transcriber(answer: (call: number) => Promise<string>) {
    const calls: Array<{ bytes: number; signal?: AbortSignal }> = []
    const transcribe = (pcm: Buffer, _rate: number, _lang: string, signal?: AbortSignal) => {
      calls.push({ bytes: pcm.length, signal })
      return answer(calls.length - 1).then((text) => transcription(text))
    }
    return { calls, transcribe }
  }

  it('a 130 s recording makes two requests before voice.end and one after, and the dial gets the joined words', async () => {
    const lines: string[] = []
    const words = ['one', 'two', 'three']
    const { calls, transcribe } = transcriber(async n => words[n]!)
    const { session, port, host } = await connect(makeHost({ transcribe, log: line => lines.push(line) }))
    try {
      port.say(HELLO); await settle()
      port.say({ t: 'voice.begin', uploadId: 'long', agentId: 'a1', sr: 16000, lang: 'en' })
      await stream(port, 130 * SECOND, { settleEvery: true })
      expect(calls.map(c => c.bytes)).toEqual([SEGMENT, SEGMENT])
      port.say({ t: 'voice.end', uploadId: 'long' })
      expect(await answerTo(port, 'long')).toMatchObject({ t: 'voice.transcript', text: 'one two three', agentId: 'a1' })
      expect(calls.map(c => c.bytes)).toEqual([SEGMENT, SEGMENT, 321_280])
      for (const call of calls) expect(call.signal).toBeInstanceOf(AbortSignal)
      expect(host.sendTurn).toHaveBeenCalledOnce()
      expect(host.sendTurn).toHaveBeenCalledWith('a1', 'one two three', undefined, TELL)
      expect(lines.filter(l => l.startsWith('cable: voice segments='))).toEqual([
        expect.stringMatching(/^cable: voice segments=3 early=2 retries=0 tail=\d+ms$/)])
    } finally { await session.stop() }
  })

  it('a long recording whose upload fails twice before Done says why at Done, and sends nothing more', async () => {
    const lines: string[] = []
    const { calls, transcribe } = transcriber(async n => {
      if (n < 2) throw new DeviceLine('voice_unavailable')
      return 'fix the login screen'
    })
    const { session, port, host } = await connect(makeHost({ transcribe, log: line => lines.push(line) }))
    try {
      port.say(HELLO); await settle()
      port.say({ t: 'voice.begin', uploadId: 'failing', agentId: 'a1', sr: 16000, lang: 'en' })
      await stream(port, 130 * SECOND, { settleEvery: true })
      expect(calls).toHaveLength(2)
      expect(port.sent.some(m => m.uploadId === 'failing')).toBe(false)
      port.say({ t: 'voice.end', uploadId: 'failing' })
      expect(await answerTo(port, 'failing')).toMatchObject({ t: 'voice.error', message: 'Voice service unavailable. Try again' })
      expect(calls).toHaveLength(2)
      expect(host.sendTurn).not.toHaveBeenCalled()
      expect(lines.filter(l => l.startsWith('cable: voice segments='))).toEqual([
        expect.stringMatching(/^cable: voice segments=1 early=1 retries=1 tail=\d+ms$/)])
    } finally { await session.stop() }
  })

  describe.each(['during the recording', 'after voice.end'])('%s', phase => {
    const afterEnd = phase === 'after voice.end'
    const HELD = 'the held words'

    it.each(['voice.abort', 'a new voice.begin', 'carry.cancel', 'the port closing'])('%s aborts the upload in flight', async trigger => {
      let release!: (words: string) => void
      const { calls, transcribe } = transcriber(n => n === 0
        ? new Promise<string>(resolve => { release = resolve })
        : Promise.resolve('fix the login screen'))
      const host = makeHost({
        transcribe,
        selectPassage: async command => command.op === 'pin'
          ? { ok: true, selectionId: 'p', revision: 2, rows: 1, extending: false, excerpt: 'source', text: 'source' }
          : { ok: false, error: 'Closed' },
      })
      const { session, port } = await connect(host)
      try {
        port.say(HELLO); await settle()
        const carried = trigger === 'carry.cancel'
        if (carried) {
          port.say({ t: 'carry.prepare', carryId: 'carry-held', requestId: 'r', agentId: 'a1', selectionId: 'p', revision: 1 })
          await vi.waitFor(() => expect(port.types()).toContain('carry.state'))
        }
        port.say({ t: 'voice.begin', uploadId: 'held', ...(carried ? { agentId: 'a2', carryId: 'carry-held' } : { agentId: 'a1' }) })
        if (afterEnd) {
          await stream(port, SECOND)
          port.say({ t: 'voice.end', uploadId: 'held' })
        } else {
          await stream(port, 61 * SECOND, { settleEvery: true })
        }
        await vi.waitFor(() => expect(calls).toHaveLength(1))
        expect(calls[0]!.signal?.aborted).toBe(false)

        if (trigger === 'voice.abort') port.say({ t: 'voice.abort', uploadId: 'held' })
        if (carried) port.say({ t: 'carry.cancel', carryId: 'carry-held' })
        if (trigger === 'the port closing') await port.close()
        if (trigger === 'a new voice.begin') {
          port.say({ t: 'voice.begin', uploadId: 'next', agentId: 'a1' })
          await stream(port, SECOND)
          port.say({ t: 'voice.end', uploadId: 'next' })
          expect(await answerTo(port, 'next')).toMatchObject({ t: 'voice.transcript', text: 'fix the login screen' })
          expect(calls).toHaveLength(2)
          expect(calls[1]!.bytes).toBe(SECOND)
        }
        await vi.waitFor(() => expect(calls[0]!.signal?.aborted).toBe(true))

        if (!afterEnd && (trigger === 'voice.abort' || carried)) {
          await stream(port, 70 * SECOND, { settleEvery: true })
          port.say({ t: 'voice.end', uploadId: 'held' })
          await answerTo(port, 'held')
          expect(calls).toHaveLength(1)
        }

        release(HELD); await settle(); await settle()
        expect(port.sent.some(m => m.t === 'voice.transcript' && m.uploadId === 'held')).toBe(false)
        expect(host.sendTurn).not.toHaveBeenCalledWith(expect.anything(), expect.stringContaining(HELD))
      } finally { await session.stop() }
    })
  })

  it.each([
    { turn: 'a draft turn whose draft is gone', fields: { draftId: 'gone', draftRevision: 1, draftOp: 'replace' },
      message: 'That draft changed. Review it again.' },
    { turn: 'a question turn with no pinned question', fields: { agentId: 'a1', questionToken: 'gone', questionIndex: 0 },
      message: 'This question changed. Open it again.' },
    { turn: 'a carry turn with no prepared carry', fields: { agentId: 'a2', carryId: 'gone' },
      message: 'The carried text expired. Choose it again.' },
    { turn: 'a search turn with no command', fields: { searchId: 's1', agentId: 'a1' },
      message: 'Choose a passage before searching.' },
    { turn: 'a form turn with no command', fields: { formId: 'f1' }, message: 'Open a field and say its name again.' },
    { turn: 'a selection turn with no agent', fields: { selectionId: 'p1' }, message: 'Choose the text again.' },
    { turn: 'a selection turn on a host that cannot pin text', fields: { selectionId: 'p1', agentId: 'a1' },
      message: 'Choose the text again.' },
  ])('a turn already refused at voice.begin uploads nothing: $turn', async ({ fields, message }) => {
    const lines: string[] = []
    const { calls, transcribe } = transcriber(async () => 'fix the login screen')
    const { session, port } = await connect(makeHost({ transcribe, log: line => lines.push(line) }))
    try {
      port.say(HELLO); await settle()
      port.say({ t: 'voice.begin', uploadId: 'refused', ...fields })
      await stream(port, 61 * SECOND, { settleEvery: true })
      port.say({ t: 'voice.end', uploadId: 'refused' })
      expect(await answerTo(port, 'refused')).toMatchObject({ t: 'voice.error', message })
      expect(calls).toHaveLength(0)
      expect(lines.some(l => l.startsWith('cable: voice segments='))).toBe(false)
    } finally { await session.stop() }
  })

  // A voice.end that arrives twice is answered "Didn't catch that" the second time, as before: it has no recording of
  // its own, so it must not stop the one the first is still transcribing.
  it("a second voice.end does not stop the first one's upload", async () => {
    let release!: (words: string) => void
    const { calls, transcribe } = transcriber(() => new Promise<string>(resolve => { release = resolve }))
    const { session, port, host } = await connect(makeHost({ transcribe }))
    try {
      port.say(HELLO); await settle()
      port.say({ t: 'voice.begin', uploadId: 'twice', agentId: 'a1' })
      await stream(port, SECOND)
      port.say({ t: 'voice.end', uploadId: 'twice' })
      await vi.waitFor(() => expect(calls).toHaveLength(1))
      port.say({ t: 'voice.end', uploadId: 'twice' })
      await vi.waitFor(() => expect(port.sent).toContainEqual(
        expect.objectContaining({ t: 'voice.error', message: "Didn't catch that", uploadId: 'twice' })))
      release('fix the login screen')
      await vi.waitFor(() => expect(port.sent).toContainEqual(
        expect.objectContaining({ t: 'voice.transcript', text: 'fix the login screen', uploadId: 'twice' })))
      expect(host.sendTurn).toHaveBeenCalledWith('a1', 'fix the login screen', undefined, TELL)
    } finally { await session.stop() }
  })
})

describe('the clock frame', () => {
  const HELLO = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.16', proto: 3, ...PRO, clock: 'v1' }
  const frames = (port: LoopbackPort) => port.sent.filter((m) => m.t === 'clock')
  const settled = async () => { for (let i = 0; i < 5; i++) await settle() }
  const tick = async () => {
    vi.advanceTimersByTime(1_000)
    await settled()
  }

  /** A dial greeted with `says`, the host's clock that of `local`. Time moves only when the test moves it. */
  async function greeted(says: Record<string, unknown> = HELLO) {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setInterval', 'clearInterval'], now: 1_700_000_000_000 })
    onTestFinished(() => { vi.useRealTimers() })
    const local = { offsetMin: 60, h24: true }
    const lines: string[] = []
    const c = await connect(makeHost({ localClock: () => local, log: (line) => lines.push(line) }))
    onTestFinished(() => c.session.stop())
    c.port.say(says)
    await settled()
    return { ...c, local, lines }
  }
  /** `ms` later on the wall clock with no tick between; the dial has just spoken, so silence does not close the port. */
  const later = (port: LoopbackPort, ms: number) => {
    vi.setSystemTime(Date.now() + ms)
    port.say({ t: 'pong' })
  }

  it('a hello with clock v1 gets a clock frame after the welcome', async () => {
    const { port, lines } = await greeted()
    const types = port.types()
    expect(types.indexOf('clock')).toBeGreaterThan(types.indexOf('welcome'))
    expect(frames(port)).toEqual([{ t: 'clock', epochS: 1_700_000_000, offsetMin: 60, h24: true }])
    expect(lines).toContain('cable: clock · session')
  })

  it('a hello without clock gets none', async () => {
    for (const clock of [undefined, 'v2', true]) {
      const { port } = await greeted({ ...HELLO, clock })
      later(port, 600_000)
      await tick()
      expect(frames(port)).toEqual([])
    }
  })

  it('the clock is sent again after 600 s', async () => {
    const { port, lines } = await greeted()
    port.sent.length = 0
    later(port, 598_000)
    await tick()
    expect(frames(port)).toEqual([])
    await tick()
    expect(frames(port)).toEqual([{ t: 'clock', epochS: Math.floor(Date.now() / 1_000), offsetMin: 60, h24: true }])
    expect(lines).toContain('cable: clock · tick')
  })

  it('an offset change sends at the next tick', async () => {
    const { port, local, lines } = await greeted()
    await tick()
    port.sent.length = 0
    local.offsetMin = 120
    await tick()
    expect(frames(port)).toEqual([expect.objectContaining({ t: 'clock', offsetMin: 120 })])
    expect(lines).toContain('cable: clock · offset')
    await tick()
    expect(frames(port)).toHaveLength(1)
  })

  // Its RAM held the time: a Pro that rebooted with its port open greets as a keepalive, then asks for its list as every
  // session it starts does (pro_cable.c).
  it('a Pro that rebooted with its port open gets it again when it asks for its list', async () => {
    const { port, lines } = await greeted()
    port.sent.length = 0
    lines.length = 0
    port.say(HELLO)
    port.say({ t: 'agents.list' })
    await settled()
    expect(frames(port)).toEqual([{ t: 'clock', epochS: 1_700_000_000, offsetMin: 60, h24: true }])
    expect(lines).toContain('cable: clock · session')
  })

  // It asks for its list at every session it starts, a new greeting's too, which has sent it already.
  it("a new greeting's ask for the list sends it not again", async () => {
    const { port } = await greeted()
    port.sent.length = 0
    port.say({ t: 'agents.list' })
    await settled()
    expect(port.types()).toContain('agents.end')
    expect(frames(port)).toEqual([])
  })

  // A lost frame may have been the clock: with the first one lost, the Pro would show no time for ten minutes.
  it('a resync sends it again', async () => {
    const { port, lines } = await greeted()
    port.sent.length = 0
    port.say({ t: 'resync' })
    await settled()
    expect(frames(port)).toEqual([{ t: 'clock', epochS: 1_700_000_000, offsetMin: 60, h24: true }])
    expect(lines).toContain('cable: clock · resync')
  })

  // A greeting anew on its port (back on a new image) keeps the time last sent, unlike a first one: a tick inside its attach
  // wait, the period up, sent the time ahead of the greeting's own (#5238).
  it('a greeting anew sends no time while its attach reads are held, then the greeting\'s once', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setInterval', 'clearInterval'], now: 1_700_000_000_000 })
    onTestFinished(() => { vi.useRealTimers() })
    let reads = Promise.resolve()
    let readsDone = () => {}
    const lines: string[] = []
    const { session, port } = await connect(makeHost({
      localClock: () => ({ offsetMin: 60, h24: true }),
      onDialAttached: () => reads,
      log: (line) => lines.push(line),
    }))
    onTestFinished(() => { readsDone(); return session.stop() })
    port.say(HELLO)
    await settled()
    expect(frames(port)).toHaveLength(1)
    reads = new Promise<void>((resolve) => { readsDone = resolve })
    later(port, 600_000)
    port.say({ ...HELLO, fw: '0.1.17' })
    await vi.waitFor(() => expect(port.sent.filter((m) => m.t === 'welcome')).toHaveLength(2))
    await tick()
    expect(frames(port)).toHaveLength(1)
    readsDone()
    await vi.waitFor(() => expect(frames(port)).toHaveLength(2))
    await tick()
    expect(frames(port)).toHaveLength(2)
    expect(lines.filter((line) => line.startsWith('cable: clock'))).toEqual(['cable: clock · session', 'cable: clock · session'])
  })

  // A round dial on firmware from before #6330 asks for the computer's date too (#5142). Its hello was send_hello in
  // devices/harness-device/firmware/main/cable_client.c: no `board`, and `settings` as ui_settings_read gives them.
  const ROUND_HELLO = {
    t: 'hello', fw: '0.1.15', product: 'harness', proto: 3, appFilter: 'v1', questionTier: 'v1', needs: 'v1',
    hw: 'cst9217+axp2101', mac: 'aa:bb',
    settings: {
      brightness: 80, character: 2, face: 466, muted: false, quiet: false, straightTitle: false, focusFace: false,
      scrollReversed: false, round: true, voiceLang: 'en',
    },
    pets: 2, petIds: [], clock: 'v1',
  }

  it('an older round dial that says clock v1 gets the same clock frame as the Pro, after the welcome', async () => {
    const pro = await greeted()
    const round = await greeted(ROUND_HELLO)
    const types = round.port.types()
    expect(types.indexOf('clock')).toBeGreaterThan(types.indexOf('welcome'))
    expect(frames(round.port)).toEqual([{ t: 'clock', epochS: 1_700_000_000, offsetMin: 60, h24: true }])
    expect(frames(round.port)).toEqual(frames(pro.port))
    expect(round.lines).toContain('cable: clock · session')
  })

  it('a round dial that does not say clock gets none, even 600 s later', async () => {
    const { clock: _, ...without } = ROUND_HELLO
    const { port } = await greeted(without)
    later(port, 600_000)
    await tick()
    expect(frames(port)).toEqual([])
  })
})

// A held pet's two buttons on a Harness Pro (#5643): Status and Needs me, each a fixed prompt typed to that agent as the
// person's own words go to it. The firmware's pull request documents the frames in devices/harness-pro/docs/cable.md.
describe("a Pro's ask", () => {
  const STATUS = "Status update: list this tab's open tasks, each with who has it, where it stands (done, in review, in progress, blocked) and what is next. A line each, no preamble."
  const NEEDS = 'What needs me right now? List only what waits on me (a decision, an answer, a review, a sign-in, a step on a device), most urgent first, a line each with the one thing you need from me. If nothing does, say so in one line.'
  const HELLO = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.16', proto: 3, ...PRO }
  const ROUND = { t: 'hello', product: 'harness', mac: 'aa:bb', fw: '0.1.6', proto: 3, appFilter: 'v1', questionTier: 'v1' }
  /** The id and the name no log line may carry. */
  const AGENT: CableAgent = { id: 'agent-7f3c', name: 'Payroll secrets', engine: 'claude' }
  const answers = (port: LoopbackPort) => port.sent.filter((m) => m.t === 'ask.done')
  const welcomed = (port: LoopbackPort) => port.sent.find((m) => m.t === 'welcome')?.features as string[]

  /** A session on a port that says [hello] (none when null), its monotonic clock held: its own log, and what it counts. */
  async function pro(over: Partial<CableHost> = {}, hello: Record<string, unknown> | null = HELLO) {
    vi.useFakeTimers({ toFake: ['performance'] })
    onTestFinished(() => { vi.useRealTimers() })
    const lines: string[] = []
    const counted: Array<[string | undefined, string]> = []
    const host = makeHost({
      listAgents: async () => [...AGENTS, AGENT], agentTotal: () => AGENTS.length + 1,
      log: (line) => lines.push(line), asked: (ask, outcome) => counted.push([ask, outcome]), ...over,
    })
    const c = await connect(host)
    onTestFinished(() => c.session.stop())
    if (hello) {
      c.port.say(hello)
      await vi.waitFor(() => expect(c.port.types()).toContain('agents.end'))
    }
    return { ...c, lines, counted }
  }

  it("the welcome names ask to a Pro and a Max, and not to a round dial", async () => {
    expect(welcomed((await pro()).port)).toContain('ask')
    expect(welcomed((await pro({}, { ...HELLO, board: 'max', hw: 'harness-max' })).port)).toContain('ask')
    expect(welcomed((await pro({}, ROUND)).port)).not.toContain('ask')
  })

  it.each([['status', STATUS], ['needs', NEEDS]])('%s on an agent of its list types its prompt to that agent, and is answered done',
    async (ask, prompt) => {
      const { host, port, counted } = await pro()
      expect(port.sent.filter((m) => m.t === 'agent').map((m) => m.id)).toEqual(['a1', 'a2', AGENT.id])
      port.say({ t: 'ask', agentId: AGENT.id, ask })
      await vi.waitFor(() => expect(answers(port)).toEqual([{ t: 'ask.done', agentId: AGENT.id, ask, ok: true }]))
      expect(vi.mocked(host.sendTurn).mock.calls).toEqual([[AGENT.id, prompt, undefined, TELL]])
      expect(counted).toEqual([[ask, 'sent']])
    })

  it.each<[string, CableHost['sendTurn']]>([
    ['refused by its machine', () => ({ ok: false, machine: 'office-imac', reason: 'unreachable' })],
    ['refused by its app', async () => ({ ok: false, message: 'Payroll secrets did not answer.' })],
    ['thrown', async () => { throw new Error('gone') }],
  ])('one whose words were %s is answered not done', async (how, sendTurn) => {
    const { port, counted, lines } = await pro({ sendTurn: vi.fn(sendTurn) })
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'status' })
    await vi.waitFor(() => expect(answers(port)).toEqual([{ t: 'ask.done', agentId: AGENT.id, ask: 'status', ok: false }]))
    expect(counted).toEqual([['status', 'refused']])
    expect(lines.filter((line) => line.startsWith('cable: ask'))).toEqual(how === 'thrown' ? ['cable: ask → failed · Error'] : [])
  })

  it('before the welcome is refused unanswered and types nothing; after it, the same is typed', async () => {
    const { host, port, counted } = await pro({}, null)
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'status' })
    await vi.waitFor(() => expect(counted).toEqual([['status', 'refused']]))
    await settle()
    expect(host.sendTurn).not.toHaveBeenCalled()
    expect(port.sent).toEqual([])
    port.say(HELLO)
    await vi.waitFor(() => expect(port.types()).toContain('agents.end'))
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'status' })
    await vi.waitFor(() => expect(answers(port)).toEqual([{ t: 'ask.done', agentId: AGENT.id, ask: 'status', ok: true }]))
    expect(vi.mocked(host.sendTurn).mock.calls).toEqual([[AGENT.id, STATUS, undefined, TELL]])
  })

  it('from a dial whose welcome named no ask is refused unanswered, and types nothing', async () => {
    const { host, port, counted } = await pro({}, ROUND)
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'needs' })
    await vi.waitFor(() => expect(counted).toEqual([['needs', 'refused']]))
    await settle()
    expect(host.sendTurn).not.toHaveBeenCalled()
    expect(answers(port)).toEqual([])
  })

  it('for an agent its list held and a later push dropped is answered not done, and types nothing', async () => {
    let agents = [...AGENTS, AGENT]
    const { host, port, session, counted } = await pro({ listAgents: async () => agents, agentTotal: () => agents.length })
    agents = [...AGENTS]
    port.sent.length = 0
    await session.syncAgents(true)
    expect(port.sent.filter((m) => m.t === 'agent').map((m) => m.id)).toEqual(['a1', 'a2'])
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'status' })
    await vi.waitFor(() => expect(answers(port)).toEqual([{ t: 'ask.done', agentId: AGENT.id, ask: 'status', ok: false }]))
    expect(host.sendTurn).not.toHaveBeenCalled()
    expect(counted).toEqual([['status', 'refused']])
  })

  it('for an agent its list does not hold is answered not done, and types nothing', async () => {
    const { host, port, counted } = await pro()
    port.say({ t: 'ask', agentId: 'gone-1', ask: 'status' })
    await vi.waitFor(() => expect(answers(port)).toEqual([{ t: 'ask.done', agentId: 'gone-1', ask: 'status', ok: false }]))
    expect(host.sendTurn).not.toHaveBeenCalled()
    expect(counted).toEqual([['status', 'refused']])
  })

  it.each<[string, Record<string, unknown>, 'status' | 'needs' | undefined]>([
    ['an ask other than the two', { agentId: AGENT.id, ask: 'later' }, undefined],
    ['an ask in other letters', { agentId: AGENT.id, ask: 'Status' }, undefined],
    ['an extra field', { agentId: AGENT.id, ask: 'status', text: 'rm -rf ~' }, 'status'],
    ['no ask', { agentId: AGENT.id }, undefined],
    ['no agentId', { ask: 'needs' }, 'needs'],
    ['an agentId that is no string', { agentId: 7, ask: 'status' }, 'status'],
    ['an agentId past 64 B', { agentId: 'a'.repeat(65), ask: 'status' }, 'status'],
    ['an agentId past 64 B in fewer letters', { agentId: '\u00e9'.repeat(33), ask: 'status' }, 'status'],
  ])('with %s is refused unanswered, and types nothing', async (_, frame, kind) => {
    const { host, port, counted } = await pro()
    port.say({ t: 'ask', ...frame })
    await vi.waitFor(() => expect(counted).toEqual([[kind, 'refused']]))
    await settle()
    expect(host.sendTurn).not.toHaveBeenCalled()
    expect(answers(port)).toEqual([])
  })

  it.each([['letters', 'a'.repeat(64)], ['two-byte letters', '\u00e9'.repeat(32)]])(
    'for an agent whose id is 64 B of %s is typed', async (_, id) => {
      const { host, port } = await pro({ listAgents: async () => [...AGENTS, { ...AGENT, id }] })
      port.say({ t: 'ask', agentId: id, ask: 'status' })
      await vi.waitFor(() => expect(answers(port)).toEqual([{ t: 'ask.done', agentId: id, ask: 'status', ok: true }]))
      expect(vi.mocked(host.sendTurn).mock.calls).toEqual([[id, STATUS, undefined, TELL]])
    })

  // Drained, never waited for: vi.waitFor moves a faked clock at each poll, past the 5 s this test holds to the millisecond.
  it("a second of the same agent within 5 s is dropped, another agent's is not, and after 5 s it is typed again", async () => {
    const { host, port, counted } = await pro()
    const answered = async (n: number) => {
      for (let i = 0; i < 50 && answers(port).length < n; i++) await settle()
      expect(answers(port)).toHaveLength(n)
    }
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'status' })
    await answered(1)
    vi.advanceTimersByTime(4_999)
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'needs' })
    await answered(2)
    port.say({ t: 'ask', agentId: 'a1', ask: 'needs' })
    await answered(3)
    vi.advanceTimersByTime(1)
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'needs' })
    await answered(4)
    expect(answers(port).map(({ agentId, ask, ok }) => `${agentId} ${ask} ${ok}`)).toEqual([
      `${AGENT.id} status true`, `${AGENT.id} needs false`, 'a1 needs true', `${AGENT.id} needs true`])
    expect(vi.mocked(host.sendTurn).mock.calls.map(([agent, text]) => [agent, text]))
      .toEqual([[AGENT.id, STATUS], ['a1', NEEDS], [AGENT.id, NEEDS]])
    expect(counted).toEqual([['status', 'sent'], ['needs', 'refused'], ['needs', 'sent'], ['needs', 'sent']])
  })

  it('a double tap while the first is still on its way types once', async () => {
    let deliver!: () => void
    const sendTurn = vi.fn(() => new Promise<SendOutcome>((resolve) => { deliver = () => resolve({ ok: true }) }))
    const { port } = await pro({ sendTurn })
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'status' })
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1))
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'status' })
    await vi.waitFor(() => expect(answers(port)).toEqual([{ t: 'ask.done', agentId: AGENT.id, ask: 'status', ok: false }]))
    deliver()
    await vi.waitFor(() => expect(answers(port)).toHaveLength(2))
    expect(answers(port)[1]).toEqual({ t: 'ask.done', agentId: AGENT.id, ask: 'status', ok: true })
    expect(sendTurn).toHaveBeenCalledTimes(1)
  })

  // A dial that loops costs a few answers a second: past them, an ask is answered nothing, as needs.text's. Its refused
  // count line is written a second at most, as its needs.* asks' lines; each sent one is, as the measure.
  it('a burst is answered four a second, and its refused counted once a second', async () => {
    const { host, port, counted } = await pro()
    for (let i = 0; i < 20; i++) port.say({ t: 'ask', agentId: 'gone-1', ask: 'status' })
    for (let i = 0; i < 20; i++) await settle()
    expect(answers(port)).toHaveLength(4)
    expect(counted).toEqual([['status', 'refused']])
    vi.advanceTimersByTime(1_000)
    port.say({ t: 'ask', agentId: 'gone-1', ask: 'status' })
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'status' })
    for (let i = 0; i < 20; i++) await settle()
    expect(answers(port)).toHaveLength(6)
    expect(answers(port).at(-1)).toEqual({ t: 'ask.done', agentId: AGENT.id, ask: 'status', ok: true })
    expect(vi.mocked(host.sendTurn).mock.calls).toEqual([[AGENT.id, STATUS, undefined, TELL]])
    expect(counted).toEqual([['status', 'refused'], ['status', 'refused'], ['status', 'sent']])
  })

  // A refused send may have typed: a pane that did not answer and an outside source say the same of words they did type.
  // So it holds the agent's 5 s as one typed does, and a refused tap waits at most that long.
  // Drained, never waited for: vi.waitFor moves a faked clock at each poll.
  it.each<[string, () => Promise<SendOutcome>]>([
    ['refused', async () => ({ ok: false, message: 'Payroll secrets did not answer.' })],
    ['thrown', async () => { throw new Error('gone') }],
  ])('a second within 5 s after words %s is dropped, and after 5 s is typed', async (_, first) => {
    let calls = 0
    const sendTurn = vi.fn(async (): Promise<SendOutcome> => (calls++ === 0 ? first() : { ok: true }))
    const { port } = await pro({ sendTurn })
    const answered = async (n: number) => {
      for (let i = 0; i < 50 && answers(port).length < n; i++) await settle()
      expect(answers(port)).toHaveLength(n)
    }
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'status' })
    await answered(1)
    vi.advanceTimersByTime(4_999)
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'status' })
    await answered(2)
    expect(sendTurn).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'status' })
    await answered(3)
    expect(answers(port).map(({ ok }) => ok)).toEqual([false, false, true])
    expect(sendTurn).toHaveBeenCalledTimes(2)
  })

  // A pane can hold the words well past 5 s: a tap in that time would type the prompt twice.
  it('a second while the first is on its way past 5 s types nothing', async () => {
    let deliver!: () => void
    const sendTurn = vi.fn(() => new Promise<SendOutcome>((resolve) => { deliver = () => resolve({ ok: true }) }))
    const { port } = await pro({ sendTurn })
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'status' })
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1))
    vi.advanceTimersByTime(65_000)
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'needs' })
    await vi.waitFor(() => expect(answers(port)).toEqual([{ t: 'ask.done', agentId: AGENT.id, ask: 'needs', ok: false }]))
    deliver()
    await vi.waitFor(() => expect(answers(port)).toHaveLength(2))
    expect(sendTurn).toHaveBeenCalledTimes(1)
  })

  // Every send's own bounds end by 85 s (the Herdr app's); a login shell's binary lookup has none, and words that never
  // answer would hold the agent for good.
  it('one whose words never answer is answered not done at 2 min, and the agent is asked again', async () => {
    const sendTurn = vi.fn<CableHost['sendTurn']>(() => new Promise<SendOutcome>(() => {}))
    const { port, lines } = await pro({ sendTurn })
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'status' })
    await vi.advanceTimersByTimeAsync(119_999)
    expect(answers(port)).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(answers(port)).toEqual([{ t: 'ask.done', agentId: AGENT.id, ask: 'status', ok: false }])
    expect(lines).toContain('cable: ask → late')
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'needs' })
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(sendTurn).mock.calls.map(([, text]) => text)).toEqual([STATUS, NEEDS])
  })

  // As form, visit and Clarify: what came of it is the port's that asked, and a dial plugged in again asked nothing.
  it('one on its way as the port closes is answered on no later port, and still counted', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    let deliver!: () => void
    const sendTurn = vi.fn(() => new Promise<SendOutcome>((resolve) => { deliver = () => resolve({ ok: true }) }))
    const counted: Array<[string | undefined, string]> = []
    const host = makeHost({
      listAgents: async () => [...AGENTS, AGENT], agentTotal: () => AGENTS.length + 1,
      asked: (ask, outcome) => counted.push([ask, outcome]), sendTurn,
    })
    const ports: LoopbackPort[] = []
    const session = new CableSession(host, tmpLog(), async (onData, onClosed) => {
      ports.push(new LoopbackPort(onData, onClosed))
      return ports.at(-1)!
    })
    onTestFinished(() => session.stop())
    session.start()
    await vi.advanceTimersByTimeAsync(0)
    ports[0].say(HELLO)
    await vi.advanceTimersByTimeAsync(100)
    expect(ports[0].types()).toContain('agents.end')
    ports[0].say({ t: 'ask', agentId: AGENT.id, ask: 'status' })
    await vi.advanceTimersByTimeAsync(0)
    expect(sendTurn).toHaveBeenCalledTimes(1)
    await ports[0].close('unplugged')
    // The tick reopens a port 2 s after it last opened one.
    await vi.advanceTimersByTimeAsync(2_000)
    ports[1].say(HELLO)
    await vi.advanceTimersByTimeAsync(100)
    expect(ports[1].types()).toContain('agents.end')
    deliver()
    await vi.advanceTimersByTimeAsync(100)
    for (const { sent } of ports) expect(sent.filter((m) => m.t === 'ask.done')).toEqual([])
    expect(counted).toEqual([['status', 'sent']])
  })

  it('its own log says no agent, name or prompt: an ask is counted by the host, by its kind and outcome alone', async () => {
    const { port, lines, counted } = await pro()
    lines.length = 0
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'status' })
    await vi.waitFor(() => expect(answers(port)).toHaveLength(1))
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'needs' })
    await vi.waitFor(() => expect(answers(port)).toHaveLength(2))
    port.say({ t: 'ask', agentId: 'gone-1', ask: 'needs' })
    await vi.waitFor(() => expect(answers(port)).toHaveLength(3))
    port.say({ t: 'ask', agentId: AGENT.id, ask: 'later' })
    await vi.waitFor(() => expect(counted).toHaveLength(3))
    expect(counted).toEqual([['status', 'sent'], ['needs', 'refused'], [undefined, 'refused']])
    for (const line of lines) expect(line).not.toMatch(/agent-7f3c|gone-1|Payroll|Status update|needs me/)
    expect(lines.filter((line) => line.startsWith('cable: ask'))).toEqual([])
  })
})

// The dial is known only by its hello.mac, so before it greets nothing says whether it was told a question: one sent then
// rang with no capabilities known, and the greeting's walk rang it again (#6157).
describe('a question before the dial greets (#6157)', () => {
  const ROUND = { t: 'hello', product: 'harness', mac: 'e2:e0:00:00:00:0a', fw: '0.1.6', proto: 3, appFilter: 'v1', questionTier: 'v1' }
  const QUESTIONS = [{ key: 'k', q: 'Run printf hi?', options: ['Yes', 'No'] }]
  const questions = (port: LoopbackPort) => port.sent.filter((m) => m.t === 'question')

  it("a question that comes before the link's first greeting sends no frame, and the greeting rings it once", async () => {
    const lines: string[] = []
    const { session, port } = await connect(makeHost({ log: (line) => { lines.push(line) } }))
    try {
      await session.question('h1', 'req-1', QUESTIONS)
      expect(questions(port)).toEqual([])
      expect(lines).toContain('cable: question · held for the greeting')
      port.say(ROUND)
      await vi.waitFor(() => expect(questions(port)).toHaveLength(1))
      // The walk is the greeting's last give: one frame by then is one in all.
      expect(questions(port)[0]).toEqual(expect.objectContaining({ id: 'req-1' }))
      expect(questions(port)[0]).not.toHaveProperty('tier')
      expect(port.types().indexOf('welcome')).toBeLessThan(port.types().indexOf('question'))
    } finally { await session.stop() }
  })

  // The core asks every open question again as the devices start: a line each would say the same thing many times.
  it('the log says it once a link, however many questions wait', async () => {
    const lines: string[] = []
    const { session } = await connect(makeHost({ log: (line) => { lines.push(line) } }))
    try {
      await session.question('h1', 'req-1', QUESTIONS)
      await session.question('h2', 'req-2', QUESTIONS)
      await session.question('h1', 'req-3', QUESTIONS)
      expect(lines.filter((line) => line === 'cable: question · held for the greeting')).toHaveLength(1)
    } finally { await session.stop() }
  })

  it('a drawer replaced before the greeting gives no question', async () => {
    const { session, port } = await connect()
    try {
      await session.question('h1', 'req-1', QUESTIONS)
      await session.replaceNotifications()
      expect(questions(port)).toEqual([])
    } finally { await session.stop() }
  })
})

// What dial-rang.json is told and asked (#6157): a recording stand-in, each test its own.
const MAC_A = 'e2:e0:00:00:00:0a'
const MAC_B = 'e2:e0:00:00:00:0b'
const RANG_ROUND = { t: 'hello', product: 'harness', mac: MAC_A, fw: '0.1.6', proto: 3, appFilter: 'v1', questionTier: 'v1' }
const RANG_ASK = [{ key: 'k', q: 'Run printf hi?', options: ['Yes', 'No'] }]
const RANG_SETTINGS = {
  brightness: 80, character: 0, face: 240, muted: false, quiet: false, straightTitle: false,
  focusFace: false, scrollReversed: false, round: true, voiceLang: 'en',
}
const PONG = { t: 'pong' }
/** [kept]: the (mac, request) pairs the file holds from before a restart. */
const rangFile = (kept: Array<[string, string]> = []) => ({
  knows: vi.fn((mac: string, id: string) => kept.some(([m, i]) => m === mac && i === id)),
  rang: vi.fn<(mac: string, id: string) => void>(),
  open: vi.fn<(id: string) => void>(),
  closed: vi.fn<(id: string) => void>(),
})
const questionsOf = (port: LoopbackPort, id: string) => port.sent.filter((m) => m.t === 'question' && m.id === id)
/** A session whose port, once closed, the tick opens again: the ports in the order they opened. */
async function reopening(host: CableHost, refuseQuestions = false) {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setInterval', 'clearInterval'] })
  onTestFinished(() => { vi.useRealTimers() })
  const ports: LoopbackPort[] = []
  const session = new CableSession(host, tmpLog(), async (onData, onClosed) => {
    const port = new LoopbackPort(onData, onClosed)
    // The first port's write fails for a question frame, as a serial write does on a pulled cable.
    if (refuseQuestions && ports.length === 0) {
      const write = port.write.bind(port)
      port.write = async (bytes) => {
        if (Buffer.from(bytes).toString('latin1').includes('"t":"question"')) throw Object.assign(new Error('refused'), { code: 'EIO' })
        return write(bytes)
      }
    }
    ports.push(port)
    return port
  })
  onTestFinished(() => session.stop())
  session.start()
  await vi.waitFor(() => expect(ports).toHaveLength(1))
  const reopened = () => vi.waitFor(() => {
    vi.advanceTimersByTime(1_000)
    expect(ports).toHaveLength(2)
  })
  return { session, ports, reopened }
}

describe('a ring is kept once the dial answers after it (#6157)', () => {
  /** That question rung on [port], and the session done with its frame. */
  const rung = async (port: LoopbackPort, id: string) => {
    await vi.waitFor(() => expect(questionsOf(port, id)).toHaveLength(1))
    await settle()
  }

  // `muted` is the dial's Sound setting (its card still pins and its glass wakes) and `quiet` stills its companion's
  // artwork alone: neither holds a ring back, and Harness has no Do not disturb or quiet hours of its own.
  it.each(['muted', 'quiet'] as const)('a ring while the dial says %s is kept all the same', async (flag) => {
    const rang = rangFile()
    const { session, port } = await connect(makeHost({ rang }))
    try {
      port.say({ ...RANG_ROUND, settings: { ...RANG_SETTINGS, [flag]: true } })
      await session.question('h1', 'req-1', RANG_ASK)
      await rung(port, 'req-1')
      port.say(PONG)
      expect(rang.rang.mock.calls).toEqual([[MAC_A, 'req-1']])
      // Said again after a change on its glass: the same.
      port.say({ t: 'settings.state', ok: true, settings: { ...RANG_SETTINGS, [flag]: true } })
      await session.question('h2', 'req-2', RANG_ASK)
      await rung(port, 'req-2')
      port.say(PONG)
      expect(rang.rang.mock.calls).toEqual([[MAC_A, 'req-1'], [MAC_A, 'req-2']])
    } finally { await session.stop() }
  })

  it('a question frame written whole and then a pong: kept for that dial', async () => {
    const rang = rangFile()
    const { session, port } = await connect(makeHost({ rang }))
    try {
      port.say(RANG_ROUND)
      await session.question('h1', 'req-1', RANG_ASK)
      await rung(port, 'req-1')
      expect(rang.rang).not.toHaveBeenCalled()
      port.say(PONG)
      expect(rang.rang.mock.calls).toEqual([[MAC_A, 'req-1']])
      // Kept once: the next frame finds nothing waiting.
      port.say(PONG)
      expect(rang.rang).toHaveBeenCalledTimes(1)
    } finally { await session.stop() }
  })

  // A round dial's or a Pro's keepalive hello comes every 15 s and says it lost what rang: a ring waiting for the 5 s
  // ping's pong could meet that hello first, and a restart soon after the ring found nothing kept.
  it('a ping goes right after the ring, and its pong keeps it', async () => {
    // The clock still: past the session's first ping, its 5 s cadence sends no other.
    stillClock()
    const rang = rangFile()
    const { session, port } = await connect(makeHost({ rang }))
    try {
      await vi.waitFor(() => expect(port.types()).toContain('ping'), { timeout: 5_000 })
      port.say(RANG_ROUND)
      await session.question('h1', 'req-1', RANG_ASK)
      await rung(port, 'req-1')
      const after = () => port.types().slice(port.sent.findIndex((m) => m.t === 'question' && m.id === 'req-1') + 1)
      await vi.waitFor(() => expect(after()).toContain('ping'))
      expect(after().filter((t) => t === 'ping')).toHaveLength(1)
      port.say(PONG)
      expect(rang.rang.mock.calls).toEqual([[MAC_A, 'req-1']])
    } finally { await session.stop() }
  })

  it('a frame other than a pong neither keeps the ring nor drops it', async () => {
    const rang = rangFile()
    const { session, port } = await connect(makeHost({ rang }))
    try {
      port.say(RANG_ROUND)
      await session.question('h1', 'req-1', RANG_ASK)
      await rung(port, 'req-1')
      // What the dial sends on its own (a change on its glass, a finger on it) can cross the ring on the wire.
      port.say({ t: 'settings.state', ok: true, settings: RANG_SETTINGS })
      port.say({ t: 'scroll', phase: 'up', dy: 0, v: 0 })
      expect(rang.rang).not.toHaveBeenCalled()
      port.say(PONG)
      expect(rang.rang.mock.calls).toEqual([[MAC_A, 'req-1']])
    } finally { await session.stop() }
  })

  // The file is told of a close at once (CableFleet.questionClose): an entry written after it would outlive its request.
  it('a request closed before the dial answers is not kept', async () => {
    const rang = rangFile()
    const { session, port } = await connect(makeHost({ rang }))
    try {
      port.say(RANG_ROUND)
      await session.question('h1', 'req-1', RANG_ASK)
      await rung(port, 'req-1')
      await session.questionClose('h1', 'req-1')
      port.say(PONG)
      expect(rang.rang).not.toHaveBeenCalled()
    } finally { await session.stop() }
  })

  it('a request another took the place of before the dial answers is not kept; the new one is', async () => {
    const rang = rangFile()
    const { session, port } = await connect(makeHost({ rang }))
    try {
      port.say(RANG_ROUND)
      await session.question('h1', 'req-1', RANG_ASK)
      await rung(port, 'req-1')
      await session.question('h1', 'req-2', RANG_ASK)
      await rung(port, 'req-2')
      port.say(PONG)
      expect(rang.rang.mock.calls).toEqual([[MAC_A, 'req-2']])
    } finally { await session.stop() }
  })

  it('a ring followed by a hello is not kept, keepalive or not', async () => {
    const rang = rangFile()
    const { session, port } = await connect(makeHost({ rang }))
    try {
      port.say(RANG_ROUND)
      await session.question('h1', 'req-1', RANG_ASK)
      await rung(port, 'req-1')
      // A dial that rebooted with its port open greets with the same mac and firmware: its RAM, and the ring, are gone.
      port.say(RANG_ROUND)
      port.say(PONG)
      expect(rang.rang).not.toHaveBeenCalled()
      await session.question('h2', 'req-2', RANG_ASK)
      await rung(port, 'req-2')
      port.say(PONG)
      expect(rang.rang.mock.calls).toEqual([[MAC_A, 'req-2']])
    } finally { await session.stop() }
  })

  it('a ring and then the link closes is not kept', async () => {
    const rang = rangFile()
    const { session, ports, reopened } = await reopening(makeHost({ rang }))
    ports[0].say(RANG_ROUND)
    await session.question('h1', 'req-1', RANG_ASK)
    await rung(ports[0], 'req-1')
    await ports[0].close('unplugged')
    await reopened()
    // Another dial on the port: its greeting rings the question again, and its answer is its own.
    ports[1].say({ ...RANG_ROUND, mac: MAC_B })
    await rung(ports[1], 'req-1')
    ports[1].say(PONG)
    expect(rang.rang.mock.calls).toEqual([[MAC_B, 'req-1']])
  })

  it('a frame the port refused to write is not kept', async () => {
    const rang = rangFile()
    const { session, ports, reopened } = await reopening(makeHost({ rang }), true)
    ports[0].say(RANG_ROUND)
    await session.question('h1', 'req-1', RANG_ASK)
    await reopened()
    ports[1].say({ ...RANG_ROUND, mac: MAC_B })
    await rung(ports[1], 'req-1')
    ports[1].say(PONG)
    expect(rang.rang.mock.calls).toEqual([[MAC_B, 'req-1']])
  })

  it('a silent row (tier list) is not kept', async () => {
    const rang = rangFile()
    const { session, port } = await connect(makeHost({ rang }))
    const NID = `${SHOWN_ONLY_PREFIX}n1`
    try {
      port.say(RANG_ROUND)
      // Eight rung fill the drawer, so a ninth is given as a frame of its own.
      for (let i = 0; i < 8; i++) await session.question(`q${i}`, `id${i}`, RANG_ASK)
      await rung(port, 'id7')
      port.say(PONG)
      expect(rang.rang).toHaveBeenCalledTimes(8)
      // Rang before the devices restarted (notices.ts): told, so past the drawer it goes back as a row with no ring.
      await session.hold('h1', NID, [{ key: 'notice', q: 'Tests pass.', options: ['In Terminal'] }])
      await session.replaceNotifications([])
      expect(questionsOf(port, NID)).toEqual([expect.objectContaining({ tier: 'list' })])
      await settle()
      port.say(PONG)
      expect(rang.rang).toHaveBeenCalledTimes(8)
    } finally { await session.stop() }
  })

  it('a needs row that rang for a pane request is kept by its request', async () => {
    const rang = rangFile()
    const row = (requestId: string, agentId: string, rings: boolean): NeedRow => ({
      id: questionRowId(requestId), agentId, engine: 'claude', text: 'Run printf hi?', at: Date.now(), kind: 'pane', act: '',
      where: 'Harness', takes: false, ...(rings ? { newAt: performance.now() } : {}),
    })
    // Read at each frame: a time of now is past the greeting's.
    const needRows = () => [row('req-1', 'h1', true), row('req-x', 'h2', true), row('req-3', 'h3', false)]
    const { session, port } = await connect(makeHost({ rang, needRows }))
    try {
      // Held: the dial has no question frame of them, so only the needs rows ring.
      await session.hold('h1', 'req-1', RANG_ASK)
      await session.hold('h3', 'req-3', RANG_ASK)
      port.say({ ...RANG_ROUND, needs: 'v1' })
      await vi.waitFor(() => expect(port.types()).toContain('needs'))
      await settle()
      const items = port.sent.find((m) => m.t === 'needs')!.items as Array<{ id: string; ring?: true }>
      expect(items.filter((item) => item.ring).map(({ id }) => id)).toEqual(expect.arrayContaining([questionRowId('req-1'), questionRowId('req-x')]))
      port.say(PONG)
      expect(rang.rang.mock.calls).toEqual([[MAC_A, 'req-1']])
    } finally { await session.stop() }
  })

  it('two dials, one file: each answer marks its own dial', async () => {
    const rang = rangFile()
    const a = await connect(makeHost({ rang }))
    const b = await connect(makeHost({ rang }))
    try {
      a.port.say(RANG_ROUND)
      b.port.say({ ...RANG_ROUND, mac: MAC_B })
      await a.session.question('h1', 'req-1', RANG_ASK)
      await b.session.question('h1', 'req-1', RANG_ASK)
      await rung(a.port, 'req-1')
      await rung(b.port, 'req-1')
      a.port.say(PONG)
      expect(rang.rang.mock.calls).toEqual([[MAC_A, 'req-1']])
    } finally {
      await a.session.stop()
      await b.session.stop()
    }
  })
})

describe('a request kept as told goes back with no ring (#6157)', () => {
  const kept = () => rangFile([[MAC_A, 'req-1']])
  const PRO_TIER = { t: 'hello', product: 'harness', mac: MAC_A, fw: '0.1.16', proto: 3, ...PRO }
  const { questionTier: _tier, ...PRO_NO_TIER } = PRO_TIER
  const { questionTier: _roundTier, ...OLD_ROUND } = RANG_ROUND
  /** The frames of req-1 once the greeting's walk gave it. */
  const given = async (port: LoopbackPort) => {
    await vi.waitFor(() => expect(questionsOf(port, 'req-1')).not.toEqual([]))
    await settle()
    return questionsOf(port, 'req-1')
  }

  it('round dial: asked before the greeting, back as a silent row', async () => {
    const lines: string[] = []
    const { session, port } = await connect(makeHost({ rang: kept(), log: (line) => { lines.push(line) } }))
    try {
      await session.question('h1', 'req-1', RANG_ASK)
      port.say(RANG_ROUND)
      expect(await given(port)).toEqual([expect.objectContaining({ tier: 'list' })])
      expect(lines).toContain('cable: told before the restart · 1')
    } finally { await session.stop() }
  })

  it('round dial: asked after the greeting, back as a silent row', async () => {
    const { session, port } = await connect(makeHost({ rang: kept() }))
    try {
      port.say(RANG_ROUND)
      await vi.waitFor(() => expect(port.types()).toContain('notif.replace'))
      await settle()
      await session.question('h1', 'req-1', RANG_ASK)
      expect(await given(port)).toEqual([expect.objectContaining({ tier: 'list' })])
    } finally { await session.stop() }
  })

  it('asked again while the dial greets, still silent', async () => {
    let read!: () => void
    const reads = new Promise<void>((resolve) => { read = resolve })
    const attached = vi.fn(() => reads)
    const { session, port } = await connect(makeHost({ rang: kept(), onDialAttached: attached }))
    try {
      port.say(RANG_ROUND)
      // The core asks its open questions again as the dial arrives: after the greeting's marking ran.
      await vi.waitFor(() => expect(attached).toHaveBeenCalled())
      await session.question('h1', 'req-1', RANG_ASK)
      read()
      expect(await given(port)).toEqual([expect.objectContaining({ tier: 'list' })])
    } finally { await session.stop() }
  })

  it('Pro with questionTier: a silent row', async () => {
    const { session, port } = await connect(makeHost({ rang: kept() }))
    try {
      await session.question('h1', 'req-1', RANG_ASK)
      port.say(PRO_TIER)
      expect(await given(port)).toEqual([expect.objectContaining({ tier: 'list' })])
    } finally { await session.stop() }
  })

  it('a Pro that does not say questionTier: the plain frame, which its firmware mutes by its id and words', async () => {
    const { session, port } = await connect(makeHost({ rang: kept() }))
    try {
      await session.question('h1', 'req-1', RANG_ASK)
      port.say(PRO_NO_TIER)
      const frames = await given(port)
      expect(frames).toHaveLength(1)
      expect(frames[0]).not.toHaveProperty('tier')
    } finally { await session.stop() }
  })

  // An older round dial files no `tier: 'list'` and mutes nothing by id: told, the question would give it no frame, and its
  // card would be gone after the restart. In doubt it rings, as before.
  it('an older round dial without questionTier: it rings, as before', async () => {
    const { session, port } = await connect(makeHost({ rang: kept() }))
    try {
      await session.question('h1', 'req-1', RANG_ASK)
      port.say(OLD_ROUND)
      const frames = await given(port)
      expect(frames).toHaveLength(1)
      expect(frames[0]).not.toHaveProperty('tier')
    } finally { await session.stop() }
  })

  it('Max (needs): its row is told as rung', async () => {
    let newAt: number | undefined
    // Its time fixed at the first read, which is the greeting's: past the greeting, so it would ring.
    const needRows = (): NeedRow[] => [{
      id: questionRowId('req-1'), agentId: 'h1', engine: 'claude', text: 'Run printf hi?', at: Date.now(), kind: 'pane', act: '',
      where: 'Harness', takes: false, newAt: newAt ??= performance.now(),
    }]
    const { session, port } = await connect(makeHost({ rang: kept(), needRows }))
    try {
      await session.question('h1', 'req-1', RANG_ASK)
      port.say({ ...PRO_TIER, board: 'max', needs: 'v1' })
      await vi.waitFor(() => expect(port.types()).toContain('needs'))
      expect(await given(port)).toEqual([expect.objectContaining({ tier: 'list' })])
      const items = port.sent.filter((m) => m.t === 'needs').flatMap((m) => m.items as Array<{ id: string; ring?: true }>)
      expect(items.filter(({ id }) => id === questionRowId('req-1'))).not.toEqual([])
      for (const item of items.filter(({ id }) => id === questionRowId('req-1'))) expect(item).not.toHaveProperty('ring')
    } finally { await session.stop() }
  })

  // The dial forgets a row as it goes, and one that came back with a take would open by itself over what is on its
  // screen: a kept row is one the person had, so it comes back as one that left.
  it('a Max that rebooted and lost its rows: the kept row comes back neither rung nor opening', async () => {
    let newAt: number | undefined
    // Its time fixed at the first read, which is the greeting's: past the greeting, so it would ring and open.
    const needRows = (): NeedRow[] => [{
      id: questionRowId('req-1'), agentId: 'h1', engine: 'claude', text: 'Run printf hi?', at: Date.now(), kind: 'pane', act: '',
      where: 'Harness', takes: true, newAt: newAt ??= performance.now(),
    }]
    const { session, port } = await connect(makeHost({ rang: kept(), needRows }))
    try {
      await session.question('h1', 'req-1', RANG_ASK)
      port.say({ ...PRO_TIER, board: 'max', needs: 'v1' })
      await vi.waitFor(() => expect(port.types()).toContain('needs'))
      expect(await given(port)).toEqual([expect.objectContaining({ tier: 'list' })])
      const rows = port.sent.filter((m) => m.t === 'needs')
        .flatMap((m) => m.items as Array<{ id: string; ring?: true; take?: true }>)
        .filter(({ id }) => id === questionRowId('req-1'))
      expect(rows).not.toEqual([])
      for (const row of rows) {
        expect(row).not.toHaveProperty('ring')
        expect(row).not.toHaveProperty('take')
      }
    } finally { await session.stop() }
  })

  it('another dial rings for it', async () => {
    const { session, port } = await connect(makeHost({ rang: kept() }))
    try {
      await session.question('h1', 'req-1', RANG_ASK)
      port.say({ ...RANG_ROUND, mac: MAC_B })
      const frames = await given(port)
      expect(frames).toHaveLength(1)
      expect(frames[0]).not.toHaveProperty('tier')
    } finally { await session.stop() }
  })

  // The core asks its open questions again at each attach: one this dial holds since its greeting is no request of the
  // last run, and its row, set aside, must not come back opening by itself.
  it('asked again after its ring was heard in this run, its row that left comes back neither rung nor opening', async () => {
    const heard: Array<[string, string]> = []
    const rang = rangFile()
    rang.knows.mockImplementation((mac, id) => heard.some(([m, i]) => m === mac && i === id))
    rang.rang.mockImplementation((mac, id) => { heard.push([mac, id]) })
    let shown = true
    let newAt: number | undefined
    const needRows = (): NeedRow[] => shown ? [{
      id: questionRowId('req-1'), agentId: 'h1', engine: 'claude', text: 'Run printf hi?', at: Date.now(), kind: 'pane', act: '',
      where: 'Harness', takes: true, newAt: newAt ??= performance.now(),
    }] : []
    const { session, port } = await connect(makeHost({ rang, needRows }))
    const last = () => port.sent.filter((m) => m.t === 'needs').at(-1)!.items as Array<{ id: string; ring?: true; take?: true }>
    try {
      await session.question('h1', 'req-1', RANG_ASK)
      port.say({ ...RANG_ROUND, needs: 'v1' })
      await vi.waitFor(() => expect(port.types()).toContain('needs'))
      await given(port)
      expect(last()).toEqual([expect.objectContaining({ ring: true, take: true })])
      port.say(PONG)
      expect(heard).toEqual([[MAC_A, 'req-1']])
      shown = false
      await session.syncNeeds()
      expect(last()).toEqual([])
      await session.question('h1', 'req-1', RANG_ASK)
      shown = true
      await session.syncNeeds()
      expect(last()).toHaveLength(1)
      expect(last()[0]).not.toHaveProperty('ring')
      expect(last()[0]).not.toHaveProperty('take')
    } finally { await session.stop() }
  })

  it('the card can still be read', async () => {
    const { session, port } = await connect(makeHost({ rang: kept() }))
    try {
      await session.question('h1', 'req-1', RANG_ASK)
      port.say(RANG_ROUND)
      expect(await given(port)).toEqual([expect.objectContaining({ tier: 'list' })])
      port.say({ t: 'question.read', agentId: 'h1', requestId: 'read-1' })
      await vi.waitFor(() => expect(port.types()).toContain('question.state'))
      expect(port.sent.find((m) => m.t === 'question.state')).toMatchObject({ ok: true, id: 'req-1' })
    } finally { await session.stop() }
  })
})
