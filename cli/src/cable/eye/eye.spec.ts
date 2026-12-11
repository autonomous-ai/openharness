import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentView } from '../../core/api.js'
import { REFUSED, type ListenerStreamHandler, type StreamEnd } from '../../services/devicesListener.js'
import { FakeEye } from '../../testing/fakeEye.js'
import { EYE_INTERFACE, EYE_PRODUCT_ID, EYE_VENDOR_ID, type DialPort } from '../serial.js'
import { createEye, type Eye, type EyeDeps } from './eye.js'
import { EYE_PCM_BYTES_PER_S, EYE_WHY } from './eyeWire.js'

const POSIX = process.platform !== 'win32'
const KEY_A = 'a'.repeat(32)
const KEY_B = 'b'.repeat(32)
const KEY_C = 'c'.repeat(32)
const JPEG_A = Buffer.from([0xff, 0xd8, ...Buffer.from('MARK-JPEG-A'), 0xff, 0xd9])
const JPEG_B = Buffer.from([0xff, 0xd8, ...Buffer.from('MARK-JPEG-B'), 0xff, 0xd9])
/** One second of 16 kHz 16-bit mono, the shortest sound the Eye sends. */
const PCM = Buffer.alloc(EYE_PCM_BYTES_PER_S, 'MARK-PCM-A')

interface Who { agentId: string; session: string; engine: 'claude' | 'codex'; name: string }
const BUILDER08: Who = { agentId: 'agent-08', session: 'session-08', engine: 'claude', name: 'Builder08' }
const BUILDER06: Who = { agentId: 'agent-06', session: 'session-06', engine: 'codex', name: 'Builder06' }
const BUILDER03: Who = { agentId: 'agent-03', session: 'session-03', engine: 'claude', name: 'Builder03' }

/** What the core's `view` gives the devices of an agent: the module reads its id, session and engine. */
const viewOf = ({ agentId, session, engine }: Who): AgentView => ({ agentId, sessionId: session, engine }) as AgentView

function eyePort(): DialPort {
  return { path: '/dev/cu.usbmodem5A7B0103', vendorId: EYE_VENDOR_ID, productId: EYE_PRODUCT_ID, serialNumber: '5a7b', session: '1', iface: EYE_INTERFACE }
}

/** One stream as the devices listener serves it: a line written drains a microtask later while its client reads, the
 *  last line is taken and the stream ends 'finished', and an end of the test's choosing ends it. */
interface Stream {
  /** Every line written to the connection, the last one included. */
  lines: unknown[]
  /** The client stops reading: no line drains and the last line is never taken. */
  stall(): void
  end(reason: StreamEnd): void
}

/** Opens [handler]'s stream for [message], as the listener does; [replaces]: the stream of the same key, which the
 *  listener ends with 'replaced' right after this one's open. */
function serve(handler: ListenerStreamHandler, message: Record<string, unknown>, replaces?: Stream): Stream | typeof REFUSED {
  const ended = new AbortController()
  const lines: unknown[] = []
  let reads = true
  let writable = false
  let run: (() => void) | undefined
  let last: { line: unknown } | undefined
  const ready = (): void => {
    if (ended.signal.aborted) return
    if (last) {
      lines.push(last.line)
      if (reads) queueMicrotask(() => ended.abort('finished'))
      return
    }
    writable = true
    run?.()
  }
  const answer = handler.open(message, {
    ended: ended.signal,
    onWritable: (next) => { run = next },
    finish: (line) => {
      if (last || ended.signal.aborted) return
      last = { line }
      if (!writable) return
      writable = false
      ready()
    },
    write: (line) => {
      if (!writable) return false
      writable = false
      lines.push(line)
      if (reads) queueMicrotask(ready)
      return true
    },
  })
  if (answer === REFUSED) return REFUSED
  replaces?.end('replaced')
  ready()
  return { lines, stall: () => { reads = false }, end: (reason) => ended.abort(reason) }
}

const doneOf = (stream: Stream): unknown => stream.lines.find((line) => typeof line === 'object' && line !== null && 'done' in line)
const dones = (stream: Stream): unknown[] => stream.lines.filter((line) => typeof line === 'object' && line !== null && 'done' in line)
const pathOf = (stream: Stream): string => (doneOf(stream) as { path: string }).path

/** Lets the open's promise, the refresh and the fake's answers land. */
const settle = () => vi.advanceTimersByTimeAsync(0)

let data: string
let eye: Eye
let fake: FakeEye
let logs: string[]
let view: AgentView[]
let names: Map<string, string>
let changes: Array<{ at: number; status: string }>
/** The Eye's bytes held back from the host while set. */
let held: Buffer[] | null
let toHost: (chunk: Buffer) => void

function make(over: Partial<EyeDeps> = {}): Eye {
  eye = createEye({
    dataDir: data,
    agents: () => view,
    displayName: (agent) => names.get(agent.agentId) ?? 'Agent',
    log: (line) => void logs.push(line),
    changed: () => void changes.push({ at: performance.now(), status: JSON.stringify(eye.status()) }),
    ...over,
  })
  return eye
}

/** The Eye's port seen and opened. */
async function open(): Promise<void> {
  eye.dock.seen([eyePort()], (port, onData, onClosed) => {
    toHost = onData
    return fake.open(port, (chunk) => {
      if (held) held.push(chunk)
      else onData(chunk)
    }, onClosed)
  })
  await settle()
}

/** Opened, then its hello; its eye.state follows a microtask later, as the firmware's does, unless [hold] keeps it
 *  back until `release`. */
async function plug({ hold = false } = {}): Promise<void> {
  await open()
  fake.hello()
  if (hold) held = []
  await settle()
}

async function release(): Promise<void> {
  const chunks = held ?? []
  held = null
  for (const chunk of chunks) toHost(chunk)
  await settle()
}

function ask(key: string, who: Who, request: { kind: 'look' } | { kind: 'listen'; secs: number } = { kind: 'look' }, replaces?: Stream): Stream {
  const stream = serve(eye.handlers.eyeAsk, { type: 'eyeAsk', ...request, key, session: who.session, engine: who.engine }, replaces)
  if (stream === REFUSED) throw new Error('the ask was refused')
  return stream
}

const show = (who: Who, text: string): Promise<unknown> =>
  Promise.resolve(eye.handlers.eyeShow.handle({ type: 'eyeShow', text, session: who.session, engine: who.engine }, new AbortController().signal))

const sent = (t: string) => fake.received.filter((message) => message.t === t)

describe('the eye module', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    data = mkdtempSync(join(tmpdir(), 'eye-module-'))
    fake = new FakeEye()
    logs = []
    view = [viewOf(BUILDER08), viewOf(BUILDER06)]
    names = new Map([[BUILDER08.agentId, BUILDER08.name], [BUILDER06.agentId, BUILDER06.name], [BUILDER03.agentId, BUILDER03.name]])
    changes = []
    held = null
  })
  afterEach(async () => {
    await eye.stop()
    vi.useRealTimers()
    rmSync(data, { recursive: true, force: true })
  })

  it('a session the view does not list gets exit 5, after a refresh', async () => {
    // Builder03 started a moment ago: the devices' copy of the view lists it only once it is read again.
    let refreshes = 0
    const late = viewOf(BUILDER03)
    make({ refresh: async () => { refreshes++; if (!view.includes(late)) view = [...view, late] } })
    await plug()

    const fresh = ask(KEY_A, BUILDER03)
    await settle()
    expect(refreshes).toBe(1)
    expect(sent('eye.look')).toEqual([expect.objectContaining({ agent: 'Builder03', kind: 'look' })])

    const stranger = ask(KEY_B, { ...BUILDER03, agentId: 'agent-x', session: 'session-x' })
    await settle()
    expect(refreshes).toBe(2)
    expect(doneOf(stranger)).toEqual({ done: 5, why: 'Run it in a Harness agent.' })
    // An engine the view lists for another session is not the caller's either.
    const wrongEngine = ask(KEY_C, { ...BUILDER08, engine: 'codex' })
    await settle()
    expect(doneOf(wrongEngine)).toEqual({ done: 5, why: 'Run it in a Harness agent.' })
    expect(sent('eye.look')).toHaveLength(1)
    expect(doneOf(fresh)).toBeUndefined()
  })

  it('a refresh that does not answer is waited on for 1 s, then the view as it is', async () => {
    make({ refresh: () => new Promise<void>(() => {}) })
    await plug()

    ask(KEY_A, BUILDER08)
    await vi.advanceTimersByTimeAsync(999)
    expect(sent('eye.look')).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(sent('eye.look')).toEqual([expect.objectContaining({ agent: 'Builder08' })])
  })

  it('a caller gone while the view is read asks nothing', async () => {
    let release = () => {}
    make({ refresh: () => new Promise<void>((resolve) => { release = resolve }) })
    await plug()

    const stream = ask(KEY_A, BUILDER08)
    await settle()
    stream.end('gone')
    release()
    await settle()
    expect(sent('eye.look')).toEqual([])
    expect(eye.status()?.activity).toEqual([])
  })

  it('an ask whose caller cannot be read ends with exit 5 and one log line', async () => {
    make({ displayName: () => { throw new TypeError('the view went away') } })
    await plug()

    const stream = ask(KEY_A, BUILDER08)
    await settle()
    expect(doneOf(stream)).toEqual({ done: 5, why: EYE_WHY.noEye })
    expect(logs.filter((line) => line.startsWith('[eye] ask'))).toEqual(['[eye] ask · failed (TypeError)'])
    expect(sent('eye.look')).toEqual([])
  })

  it("the Eye names the daemon's name for the agent and its lab", async () => {
    names.set(BUILDER06.agentId, `\u001b[31m${'x'.repeat(200)}\u0007`)
    make()
    await plug()

    ask(KEY_A, BUILDER08)
    ask(KEY_B, BUILDER06, { kind: 'listen', secs: 5 })
    await settle()
    const first = fake.lastAsk()!
    expect(sent('eye.look')).toEqual([
      { t: 'eye.look', ask: first, agent: 'Builder08', lab: 'Anthropic', engine: 'Claude Code', kind: 'look' },
    ])
    fake.image(first, JPEG_A)
    await settle()

    const long = `[31m${'x'.repeat(60)}`
    expect(long).toHaveLength(64)
    expect(sent('eye.look')[1]).toEqual(
      { t: 'eye.look', ask: fake.lastAsk(), agent: long, lab: 'OpenAI', engine: 'Codex', kind: 'listen', secs: 5 },
    )
    fake.fail(fake.lastAsk()!, 'dark')
    await settle()
    expect(eye.status()?.activity).toEqual([
      { at: expect.any(Number), agent: 'Builder08', lab: 'Anthropic', kind: 'look', outcome: 'sent' },
      { at: expect.any(Number), agent: long, lab: 'OpenAI', kind: 'listen', secs: 5, outcome: 'fail-dark' },
    ])
  })

  it("two callers in line each get their own path, never the other's", async () => {
    make()
    await plug()

    const a = ask(KEY_A, BUILDER08)
    const b = ask(KEY_B, BUILDER06)
    await settle()
    expect(b.lines).toEqual([{ line: 'queued', ahead: 1, current: 'Builder08', kind: 'look' }])
    fake.image(fake.lastAsk()!, JPEG_A)
    await settle()
    fake.image(fake.lastAsk()!, JPEG_B)
    await settle()

    const folder = join(data, 'eye')
    const [pathA, pathB] = [pathOf(a), pathOf(b)]
    expect(relative(folder, pathA)).toMatch(/^[0-9a-f]{32}[/\\]look\.jpg$/)
    expect(relative(folder, pathB)).toMatch(/^[0-9a-f]{32}[/\\]look\.jpg$/)
    expect(readFileSync(pathA)).toEqual(JPEG_A)
    expect(readFileSync(pathB)).toEqual(JPEG_B)
    const [nameA, nameB] = [pathA, pathB].map((path) => relative(folder, dirname(path)))
    expect(nameA).not.toBe(nameB)
    expect(JSON.stringify(a.lines)).not.toContain(nameB)
    expect(JSON.stringify(b.lines)).not.toContain(nameA)
    expect(b.lines).toEqual([
      { line: 'queued', ahead: 1, current: 'Builder08', kind: 'look' },
      { line: 'capturing' },
      { done: 0, path: pathB },
    ])
    if (POSIX) {
      expect(statSync(folder).mode & 0o777).toBe(0o700)
      for (const path of [pathA, pathB]) {
        expect(statSync(dirname(path)).mode & 0o777).toBe(0o700)
        expect(statSync(path).mode & 0o777).toBe(0o600)
      }
    }
    // Delivered: each file stays for its 10 minutes once its caller took the path.
    expect(existsSync(pathA) && existsSync(pathB)).toBe(true)
  })

  it("a file past its wall-clock due time goes at the fleet's next scan, the next ask or the next show", async () => {
    make()
    await plug()
    // Each step: a look delivered, then asleep 10 min 1 s (the wall clock moves, the timers and performance.now() do not).
    const delivered = async (key: string): Promise<string> => {
      const stream = ask(key, BUILDER08)
      await settle()
      fake.image(fake.lastAsk()!, JPEG_A)
      await settle()
      vi.setSystemTime(Date.now() + 10 * 60_000 + 1_000)
      const path = pathOf(stream)
      expect(existsSync(path)).toBe(true)
      return path
    }
    const outlived = () => logs.filter((line) => line.startsWith('[eye] files · outlived'))

    const scanned = await delivered(KEY_A)
    await open()
    expect(existsSync(scanned)).toBe(false)
    expect(outlived()).toEqual(['[eye] files · outlived wallDue by 1 s'])

    const asked = await delivered(KEY_B)
    ask(KEY_C, BUILDER06)
    expect(existsSync(asked)).toBe(false)
    expect(outlived()).toHaveLength(2)
    await settle()
    fake.fail(fake.lastAsk()!, 'dark')
    await settle()

    await vi.advanceTimersByTimeAsync(2_000)
    const shown = await delivered('d'.repeat(32))
    await show(BUILDER06, 'done')
    expect(existsSync(shown)).toBe(false)
    expect(outlived()).toHaveLength(3)
  })

  it('an ask before the first eye.state waits for it', async () => {
    make()
    // The Eye's eye.state after its welcome is held back: the ask comes between the two.
    await plug({ hold: true })
    expect(eye.status()?.state).toEqual({ plugged: true, on: false, lens: 'unknown', aimed: false })

    const stream = ask(KEY_A, BUILDER08)
    await settle()
    expect(sent('eye.look')).toEqual([])
    expect(doneOf(stream)).toBeUndefined()

    await release()
    expect(sent('eye.look')).toHaveLength(1)
    expect(stream.lines).toEqual([{ line: 'capturing' }])
  })

  it('an ask before the first eye.state of an Eye that is off fails as off', async () => {
    // Off before its port opens: the eye.state after the welcome says so.
    fake.state({ lens: 'clear', aimed: true, on: false })
    make()
    await plug({ hold: true })

    const stream = ask(KEY_A, BUILDER08)
    await settle()
    expect(doneOf(stream)).toBeUndefined()
    await release()
    expect(doneOf(stream)).toEqual({ done: 4, why: 'The Eye is off. Ask a person to turn it on.' })
    expect(sent('eye.look')).toEqual([])
  })

  it('a name cut at 64 through an emoji loses the half of it', async () => {
    // The emoji's two UTF-16 units are the 64th and 65th: a cut at 64 would leave its first alone.
    names.set(BUILDER08.agentId, `${'x'.repeat(63)}\u{1F600}`)
    make()
    await plug()

    ask(KEY_A, BUILDER08)
    await settle()
    expect(sent('eye.look')).toEqual([expect.objectContaining({ agent: 'x'.repeat(63) })])
  })

  it('with the Eye off, an ask fails as off and the Eye gets no eye.look', async () => {
    make()
    await plug()
    fake.state({ lens: 'clear', aimed: true, on: false })
    await settle()

    const stream = ask(KEY_A, BUILDER08)
    await settle()
    expect(doneOf(stream)).toEqual({ done: 4, why: EYE_WHY.off })
    expect(sent('eye.look')).toEqual([])
    expect(eye.status()?.activity).toEqual([
      { at: expect.any(Number), agent: 'Builder08', lab: 'Anthropic', kind: 'look', outcome: 'fail-off' },
    ])
  })

  it.runIf(POSIX)('an eye folder others can write to ends a look with exit 4 and one log line', async () => {
    mkdirSync(join(data, 'eye'), { mode: 0o700 })
    chmodSync(join(data, 'eye'), 0o777)
    make()
    await plug()

    const stream = ask(KEY_A, BUILDER08)
    await settle()
    fake.image(fake.lastAsk()!, JPEG_A)
    await settle()
    expect(doneOf(stream)).toEqual({ done: 4, why: 'No photo came through. Ask again.' })
    expect(logs.filter((line) => line.includes('folder refused'))).toHaveLength(1)
  })

  it('a stream that ends before its done line is taken removes the file', async () => {
    make()
    await plug()

    const stream = ask(KEY_A, BUILDER08)
    await settle()
    stream.stall()
    fake.image(fake.lastAsk()!, JPEG_A)
    await settle()
    const path = pathOf(stream)
    expect(existsSync(path)).toBe(true)

    stream.end('stalled')
    await settle()
    expect(existsSync(path)).toBe(false)
    expect(existsSync(dirname(path))).toBe(false)
  })

  it('a caller that quits mid-look stops it on the Eye, and the next in line gets its eye.look', async () => {
    make()
    await plug()

    const a = ask(KEY_A, BUILDER08)
    const b = ask(KEY_B, BUILDER06)
    await settle()
    const first = fake.lastAsk()!
    a.end('gone')
    await settle()
    expect(sent('eye.close')).toEqual([{ t: 'eye.close', ask: first, why: 'cancelled' }])
    expect(sent('eye.look')).toEqual([
      expect.objectContaining({ ask: first, agent: 'Builder08' }),
      expect.objectContaining({ agent: 'Builder06' }),
    ])
    // The Eye ended the closed ask: the next look runs.
    fake.image(fake.lastAsk()!, JPEG_B)
    await settle()
    expect(readFileSync(pathOf(b))).toEqual(JPEG_B)
    expect(eye.status()?.activity).toEqual([
      { at: expect.any(Number), agent: 'Builder08', lab: 'Anthropic', kind: 'look', outcome: 'cancelled' },
      { at: expect.any(Number), agent: 'Builder06', lab: 'OpenAI', kind: 'look', outcome: 'sent' },
    ])
  })

  it('the same key again moves the ask to the new stream, and it is done once', async () => {
    make()
    await plug()

    // The client asks again while the first stream is open: the ask goes on there, with no second eye.look.
    const first = ask(KEY_A, BUILDER08)
    await settle()
    const second = ask(KEY_A, BUILDER08, { kind: 'look' }, first)
    await settle()
    expect(sent('eye.look')).toHaveLength(1)
    expect(sent('eye.close')).toEqual([])
    fake.image(fake.lastAsk()!, JPEG_A)
    await settle()
    expect(dones(first)).toEqual([])
    expect(dones(second)).toEqual([{ done: 0, path: expect.any(String) }])

    // Its done line given but not taken, the client asks again: the new stream is given the same path, and the file
    // stays once that one takes it.
    const third = ask(KEY_B, BUILDER06)
    await settle()
    third.stall()
    fake.image(fake.lastAsk()!, JPEG_B)
    await settle()
    const fourth = ask(KEY_B, BUILDER06, { kind: 'look' }, third)
    await settle()
    expect(dones(fourth)).toEqual([{ done: 0, path: pathOf(third) }])
    expect(existsSync(pathOf(fourth))).toBe(true)
    expect(sent('eye.look')).toHaveLength(2)
    expect(eye.status()?.activity.map(({ outcome }) => outcome)).toEqual(['sent', 'sent'])

    // An ask answered at once, again before its answer was taken: the same answer.
    const stranger = { ...BUILDER03, session: 'session-x' }
    const fifth = ask(KEY_C, stranger)
    fifth.stall()
    await settle()
    const sixth = ask(KEY_C, stranger, { kind: 'look' }, fifth)
    await settle()
    expect(dones(sixth)).toEqual([{ done: 5, why: EYE_WHY.notAgent }])
  })

  it('the same key with another caller or request is refused; the same ask again is told where it is', async () => {
    make()
    await plug()

    const first = ask(KEY_A, BUILDER08)
    const second = ask(KEY_B, BUILDER06)
    await settle()
    const queued = { line: 'queued', ahead: 1, current: 'Builder08', kind: 'look' }
    expect(second.lines).toEqual([queued])

    // Another session, another engine, another kind or other seconds: not the command that asked, so it takes nothing.
    for (const other of [
      { kind: 'look', session: BUILDER08.session, engine: BUILDER08.engine },
      { kind: 'look', session: BUILDER06.session, engine: 'claude' },
      { kind: 'listen', secs: 5, session: BUILDER06.session, engine: BUILDER06.engine },
    ]) {
      expect(serve(eye.handlers.eyeAsk, { type: 'eyeAsk', key: KEY_B, ...other })).toBe(REFUSED)
    }

    // The same command again is told its place at once, and the capturing one that it captures.
    const secondAgain = ask(KEY_B, BUILDER06, { kind: 'look' }, second)
    const firstAgain = ask(KEY_A, BUILDER08, { kind: 'look' }, first)
    await settle()
    expect(secondAgain.lines).toEqual([queued])
    expect(firstAgain.lines).toEqual([{ line: 'capturing' }])
    fake.image(fake.lastAsk()!, JPEG_A)
    await settle()
    expect(readFileSync(pathOf(firstAgain))).toEqual(JPEG_A)
    expect(secondAgain.lines.at(-1)).toEqual({ line: 'capturing' })
    expect(sent('eye.look')).toHaveLength(2)
  })

  it('show: one line per agent every 2 s, none while a look runs, and none with no Eye', async () => {
    make()
    expect(await show(BUILDER08, 'flashing')).toEqual({ done: 5, why: EYE_WHY.noEye })
    await plug()

    expect(await show(BUILDER08, 'flashing')).toEqual({ done: 0 })
    expect(sent('eye.show')).toEqual([{ t: 'eye.show', agent: 'Builder08', text: 'flashing' }])
    expect(await show(BUILDER08, 'again')).toEqual({ done: 6, why: 'One line every 2 s.' })
    expect(await show(BUILDER06, 'mine')).toEqual({ done: 0 })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await show(BUILDER08, 'again')).toEqual({ done: 0 })
    expect(await show({ ...BUILDER08, session: 'session-x' }, 'who')).toEqual({ done: 5, why: 'Run it in a Harness agent.' })

    await vi.advanceTimersByTimeAsync(2_000)
    ask(KEY_A, BUILDER06)
    await settle()
    expect(await show(BUILDER08, 'during')).toEqual({ done: 6, why: 'The Eye is busy. Ask again.' })
    expect(sent('eye.show').map(({ text }) => text)).toEqual(['flashing', 'mine', 'again'])
    expect(logs.filter((line) => line.startsWith('[eye] show'))).toEqual([
      '[eye] show · shown', '[eye] show · limited', '[eye] show · shown', '[eye] show · shown', '[eye] show · limited',
    ])
  })

  it('bodies the command would not send are refused', async () => {
    make()
    await plug()
    const body = { type: 'eyeAsk', kind: 'look', key: KEY_A, session: BUILDER08.session, engine: 'claude' }
    expect(eye.handlers.eyeAsk.keyed?.key(body)).toBe(KEY_A)
    for (const bad of [
      { ...body, key: 'A'.repeat(32) },
      { ...body, key: 'a'.repeat(31) },
      { ...body, secs: 5 },
      { ...body, kind: 'listen' },
      { ...body, kind: 'listen', secs: 31 },
      { ...body, kind: 'listen', secs: 0 },
      { ...body, kind: 'listen', secs: 1.5 },
      { ...body, kind: 'listen', secs: '5' },
      { ...body, kind: 'watch' },
      { ...body, engine: 'cursor' },
      { ...body, engine: 'toString' },
      { ...body, session: 's'.repeat(129) },
      { ...body, session: 'a b' },
      { ...body, on: true },
    ]) {
      expect(serve(eye.handlers.eyeAsk, bad), JSON.stringify(bad)).toBe(REFUSED)
    }
    expect(eye.handlers.eyeAsk.keyed?.key({ ...body, key: 'z'.repeat(32) })).toBe(REFUSED)

    const said = { type: 'eyeShow', text: 'ok ✓', session: BUILDER08.session, engine: 'claude' }
    for (const bad of [
      { ...said, text: 'x'.repeat(61) },
      { ...said, text: 'café' },
      { ...said, text: '' },
      { ...said, text: 5 },
      { ...said, engine: 'cursor' },
      { ...said, session: 's'.repeat(129) },
      { ...said, on: true },
    ]) {
      expect(await eye.handlers.eyeShow.handle(bad, new AbortController().signal), JSON.stringify(bad)).toBe(REFUSED)
    }
    await settle()
    expect(fake.received.filter((message) => message.t !== 'welcome' && message.t !== 'ping')).toEqual([])
    expect(await eye.handlers.eyeShow.handle(said, new AbortController().signal)).toEqual({ done: 0 })
  })

  it('status is undefined until an Eye greets, then holds no ask, path, image, sound or show text', async () => {
    make()
    expect(eye.status()).toBeUndefined()
    await open()
    expect(eye.status()).toBeUndefined()
    fake.hello()
    await settle()
    expect(eye.status()).toEqual({
      id: 'eye:5A7B:2',
      state: { plugged: true, on: true, lens: 'clear', aimed: true },
      activity: [],
    })

    const seen: string[] = []
    const note = () => void seen.push(JSON.stringify(eye.status()))
    const look = ask(KEY_A, BUILDER08)
    await settle()
    note()
    const lookAsk = fake.lastAsk()!
    fake.image(lookAsk, JPEG_A)
    await settle()
    note()
    const listen = ask(KEY_B, BUILDER06, { kind: 'listen', secs: 5 })
    await settle()
    note()
    const listenAsk = fake.lastAsk()!
    fake.sound(listenAsk, PCM)
    await settle()
    note()
    expect(pathOf(listen)).toMatch(/[/\\]listen\.wav$/)
    expect(readFileSync(pathOf(listen)).subarray(44)).toEqual(PCM)
    expect(await show(BUILDER08, 'SHOWN-LINE-7')).toEqual({ done: 0 })
    note()
    fake.state({ lens: 'covered', aimed: false, on: true })
    await settle()
    note()
    expect(eye.status()?.state).toEqual({ plugged: true, on: true, lens: 'covered', aimed: false })

    const folders = [look, listen].map((stream) => relative(join(data, 'eye'), dirname(pathOf(stream))))
    const pcmHash = createHash('sha256').update(PCM).digest('hex')
    for (const status of [...seen, ...changes.map(({ status }) => status)]) {
      for (const secret of [lookAsk, listenAsk, KEY_A, KEY_B, ...folders, 'look.jpg', 'listen.wav', 'SHOWN-LINE-7', 'MARK-JPEG-A', 'MARK-PCM-A', pcmHash, data]) {
        expect(status).not.toContain(secret)
      }
    }
    expect(Object.keys(eye.status()!)).toEqual(['id', 'state', 'activity'])

    fake.unplug()
    await settle()
    expect(eye.status()).toEqual(expect.objectContaining({ id: 'eye:5A7B:2', state: expect.objectContaining({ plugged: false }) }))
  })

  it('changed is coalesced: at most once per 250 ms, and not for a status that did not change', async () => {
    make()
    await plug()
    // The hello is said at once; its eye.state, a microtask later, waits out the 250 ms.
    expect(changes).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(249)
    expect(changes).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(changes).toHaveLength(2)
    expect(JSON.parse(changes[1]!.status).state).toEqual({ plugged: true, on: true, lens: 'clear', aimed: true })

    // The same state again changes nothing.
    await vi.advanceTimersByTimeAsync(1_000)
    fake.state({ lens: 'clear', aimed: true, on: true })
    await settle()
    expect(changes).toHaveLength(2)

    // A burst: the first at once, the rest as one, 250 ms on.
    for (const lens of ['covered', 'clear', 'covered', 'clear', 'covered'] as const) fake.state({ lens, aimed: true, on: true })
    await settle()
    expect(changes).toHaveLength(3)
    // An ask joining the line changes no status; its end does.
    ask(KEY_A, BUILDER08)
    ask(KEY_B, BUILDER06)
    await settle()
    fake.fail(fake.lastAsk()!, 'blurry')
    await settle()
    expect(changes).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(250)
    expect(changes).toHaveLength(4)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(changes).toHaveLength(4)

    const gaps = changes.slice(1).map(({ at }, index) => at - changes[index]!.at)
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(250)
    for (let index = 1; index < changes.length; index++) expect(changes[index]!.status).not.toBe(changes[index - 1]!.status)
    expect(changes.at(-1)!.status).toBe(JSON.stringify(eye.status()))
  })

  it('the Eye restarting ends the current ask with exit 5', async () => {
    make()
    await plug()

    const stream = ask(KEY_A, BUILDER08)
    await settle()
    // A hello of the same boot, mid-look: nothing changes.
    fake.hello()
    await settle()
    expect(doneOf(stream)).toBeUndefined()
    expect(await show(BUILDER06, 'during')).toEqual({ done: 6, why: EYE_WHY.busy })

    fake.restart()
    fake.hello()
    await settle()
    expect(doneOf(stream)).toEqual({ done: 5, why: 'No Eye on this computer.' })
    expect(eye.status()?.activity.map(({ outcome }) => outcome)).toEqual(['unplugged'])
    expect(sent('welcome')).toHaveLength(2)
  })

  it('stop ends every ask with exit 5, stops the look on the Eye and empties the folder', async () => {
    make()
    await plug()
    const done = ask(KEY_C, BUILDER08)
    await settle()
    fake.image(fake.lastAsk()!, JPEG_A)
    await settle()
    expect(existsSync(pathOf(done))).toBe(true)

    const a = ask(KEY_A, BUILDER08)
    const b = ask(KEY_B, BUILDER06)
    await settle()
    const current = fake.lastAsk()!

    await eye.stop()
    await settle()
    expect(doneOf(a)).toEqual({ done: 5, why: EYE_WHY.noEye })
    expect(doneOf(b)).toEqual({ done: 5, why: EYE_WHY.noEye })
    expect(sent('eye.close')).toEqual([{ t: 'eye.close', ask: current, why: 'cancelled' }])
    expect(readdirSync(join(data, 'eye'))).toEqual([])
    expect(eye.status()?.state.plugged).toBe(false)
    // The port is closed: a hello reaches no one.
    fake.hello()
    await settle()
    expect(sent('welcome')).toHaveLength(1)
  })
})
