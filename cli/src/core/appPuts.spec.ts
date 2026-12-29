/**
 * #6217, end to end in one process: what the phone and the Desktop put in an agent's box themselves, sent as each sends it
 * (mobile/test/terminal_session_protocol_test.dart, desktop/test/terminal_session_test.dart "the app's own puts"), reaches
 * the terminal stream, which tells it to the agent's input as that app's put (lib/terminalStreamManager.ts `onPut`, bound
 * as core/main.ts binds it); then the app's message, with `marksPuts`, is read against the box in the pane's lock
 * (core/input.ts `personHold`). Ported from Tester03's run of the five boxes they found a picture or a file left in,
 * on Claude Code and Codex: the message goes once with the app's own puts, and waits for another app's.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readInlineScreen } from '../testing/inlineScreen.js'
import { inlineSubmission } from '../testing/inlineSubmission.js'
import type { RegisteredSession } from '../lib/registry.js'
import { boxEmpty, type SessionInputDelivery } from '../lib/sessionInput.js'
import { TERMINAL_ACTION_SUCCEEDED, type TerminalActionResult, type TerminalStreamHandle } from '../lib/terminalTypes.js'
import type { TerminalBackendCoordinator } from '../lib/terminalBackendCoordinator.js'
import { TerminalBinaryKind } from '../lib/terminalBinary.js'
import { TerminalStreamManager } from '../lib/terminalStreamManager.js'
import { MoveGate } from '../lib/hostMove/gate.js'
import { writeImageToOsClipboard } from '../lib/osClipboard.js'
import { writePasteDropFile, writePasteImageFile } from '../lib/pasteDropFiles.js'
import { createInput, type InputDeps } from './input.js'

// The computer's clipboard and temporary folder are the host's: a picture's bytes are handed over in memory here.
vi.mock('../lib/osClipboard.js', () => ({ writeImageToOsClipboard: vi.fn() }))
vi.mock('../lib/pasteDropFiles.js', () => ({ writePasteImageFile: vi.fn(), writePasteDropFile: vi.fn() }))

const ok: TerminalActionResult = { state: 'succeeded', dispatch: 'executed' }
const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
const NOTES = Buffer.from('made-up notes\n')
const PATH = '/tmp/made-up/0a1b2c3d-notes.md'
const CONTENT = 'what is in this'
const MESSAGE_ID = 'b7e23ec2-9af1-4c3e-8d0a-0d8f1c2b3a45'

/** The pane: whatever is written reaches it, and a stream's screen is never read here (the input reads its own capture). */
class FakeStream implements TerminalStreamHandle {
  constructor(private readonly written: string[]) {}
  readonly runtime = { backend: 'tmux' as const, paneId: '%1' }
  beginSnapshot() {}
  endSnapshot() {}
  async snapshot() { return { state: 'succeeded' as const, value: { bytes: Buffer.from('\u001bc'), cols: 80, rows: 30 } } }
  async writeRaw(bytes: Uint8Array) { this.written.push(Buffer.from(bytes).toString()); return TERMINAL_ACTION_SUCCEEDED }
  async pasteRaw(text: string) { this.written.push(text); return TERMINAL_ACTION_SUCCEEDED }
  async resize() { return TERMINAL_ACTION_SUCCEEDED }
  async scroll() { return TERMINAL_ACTION_SUCCEEDED }
  async pauseOutput() { return TERMINAL_ACTION_SUCCEEDED }
  async resumeOutput() { return TERMINAL_ACTION_SUCCEEDED }
  async close() {}
}

const registered = (agentId: string, engine: string): RegisteredSession => ({
  agentId, sessionId: `${agentId}-s`, engine, active: true, registeredAt: 0, touchedAt: 0,
  runtimes: [{ backend: 'tmux', paneId: '%1' }], primaryRuntimeKey: 'tmux:default:%1',
}) as unknown as RegisteredSession
const agents = new Map([['a1', registered('a1', 'claude')], ['cx', registered('cx', 'codex')]])

/** The two apps, each as the computer knows it (backendSocket.ts `clientKey`): the phone by its paired identity, the
 *  Desktop on this computer as `local`. */
type App = 'phone' | 'desktop'
const KEY: Record<App, string> = { phone: 'identity-phone', desktop: 'local' }
const CONN: Record<App, string> = { phone: 'phone-1', desktop: 'window-1' }
const other = (app: App): App => app === 'phone' ? 'desktop' : 'phone'

/** What an app puts in the box. */
type Put = 'picture' | 'file'

/** One agent's input and terminal stream, bound as core/main.ts binds them, and the pane the input reads. */
function world() {
  const calls: string[] = [], written: string[] = [], moveGate = new MoveGate(), onKey: { now?: () => void } = {}, slow = { echo: 0 }
  let pane = ''
  const capture = vi.fn(async (): Promise<string | null> => pane)
  const input: InputDeps = {
    readScreen: readInlineScreen,
    moveGate,
    writesUnderWay: (id) => streams.writesUnderWay(id),
    submission: { ...inlineSubmission, echo: async (...args) => {
      if (slow.echo) await new Promise((done) => setTimeout(done, slow.echo))
      return inlineSubmission.echo(...args)
    } },
    sessionTurnOpen: () => true,
    resolve: (id) => agents.get(id),
    byAgent: (id) => agents.get(id),
    terminal: {
      captureTerminal: capture,
      captureSized: async () => { const text = await capture(); return text === null ? null : { text } },
      validateTerminal: vi.fn(async () => true),
      terminalGone: async () => false,
      submitTerminalAction: vi.fn(async (id: string, text: string) => { calls.push(`submit ${id} ${text}`); written.push('the message'); return ok }),
      keyTerminalAction: vi.fn(async (id: string, key: string) => { calls.push(`key ${id} ${key}`); onKey.now?.(); return ok }),
      pinTerminalControl: vi.fn(() => () => {}),
      terminalShell: async () => 'unknown',
    },
    deliveries: { settled: vi.fn(), canWrite: vi.fn(() => true) },
    device: () => ({ delivery: vi.fn((_event: SessionInputDelivery) => {}), inputDispatched: vi.fn(), inputStatus: vi.fn(), agentGone: vi.fn() }),
    clients: { send: vi.fn(), sendCommander: vi.fn() },
    agentIdFor: (sessionId) => [...agents.values()].find((row) => row.sessionId === sessionId)?.agentId ?? sessionId,
    openTurn: vi.fn(async () => []),
    emit: vi.fn(),
    markWordsInBox: vi.fn(),
  }
  const inputs = createInput(input)
  const sent: Array<{ connId: string; type: string; payload: Record<string, unknown> }> = []
  const streams = new TerminalStreamManager({
    terminals: { openStream: async () => ({ state: 'succeeded' as const, value: new FakeStream(written) }) } as unknown as TerminalBackendCoordinator,
    resolveAgent: (id) => agents.get(id),
    sendTarget: (connId, type, payload) => { sent.push({ connId, type, payload }); return true },
    sendBinaryTarget: () => true,
    streamingAvailable: true,
    moveGate,
    now: () => Date.now(),
    clientKey: (connId) => (Object.keys(CONN) as App[]).map((app) => CONN[app] === connId ? KEY[app] : null).find(Boolean) ?? null,
    onInput: (agentId, typed) => { if (typed) inputs.input.personTyped(agentId) },
    onPut: (agentId, { client }) => inputs.input.appPut(agentId, client),
    onLanded: (agentId) => inputs.input.landed(agentId),
    onUnmarkedPut: (agentId) => inputs.input.personTyped(agentId),
    onArrow: (agentId) => inputs.input.arrowPressed(agentId),
  })

  /** An app's terminal on the agent, opened as it opens one, and its line of keys. */
  const open = async (app: App, agentId: string) => {
    const connId = CONN[app]
    await streams.handleFrame(connId, 'terminal_open', { requestId: `open-${app}`, protocolVersion: 3, agentId, cols: 80, rows: 30 })
    const streamId = sent.findLast((frame) => frame.type === 'terminal_ready' && frame.connId === connId)!.payload.streamId as string
    let seq = 0
    const binary = (kind: TerminalBinaryKind, bytes: Uint8Array, at = 0) => streams.handleBinary(connId, { kind, streamId, seq: at, compressed: false, bytes })
    const upload = async (begin: Record<string, unknown>, kind: TerminalBinaryKind, bytes: Uint8Array) => {
      await streams.handleFrame(connId, 'terminal_chunked_upload_begin', { streamId, totalBytes: bytes.length, ...begin })
      expect(sent.at(-1)?.payload).toMatchObject({ streamId, accepted: true })
      await binary(kind, bytes)
    }
    return {
      /** What the app's own way of putting [put] sends, marked as it marks it on a computer that reads the marks. */
      put: async (put: Put) => {
        if (app === 'phone') {
          // The picture picker and the file attach upload it, begun as the app's (terminal_page.dart `_sendImage`,
          // terminal_file_send.dart).
          if (put === 'picture') await upload({ uploadKind: 'image', put: 'app' }, TerminalBinaryKind.imagePaste, PNG)
          else await upload({ uploadKind: 'file', filename: '0a1b2c3d-notes.md', put: 'app' }, TerminalBinaryKind.pasteFile, NOTES)
        } else if (put === 'picture') {
          // A picture dropped on a pane here: the Desktop writes its own clipboard, and its Ctrl+V is the app's (pane_grid.dart
          // `_dropImage`), in the line of keys.
          await binary(TerminalBinaryKind.appInput, Uint8Array.of(0x16), seq++)
        } else {
          // A file dropped on a pane here: its path, pasted as the app's (pane_grid.dart `_dropFile`).
          await binary(TerminalBinaryKind.appPaste, Buffer.from(PATH))
        }
      },
      /** A person's keys in the same terminal: unmarked, whichever app they were typed in. */
      type: async (words: string) => { await binary(TerminalBinaryKind.input, Buffer.from(words), seq++) },
      /** A person's Cmd-V picture in a Desktop tile, or an older phone's: an upload with no mark. */
      pastePicture: async () => { await upload({ uploadKind: 'image' }, TerminalBinaryKind.imagePaste, PNG) },
    }
  }

  /** The app's message from its chat, as it sends it to a computer that reads the marks. */
  const message = (app: App, agentId: string) =>
    inputs.messageRequest({ agentId, content: CONTENT, messageId: MESSAGE_ID, marksPuts: true }, () => {}, KEY[app])
  /** Each state the app was told for its message, in order. */
  const told = () => vi.mocked(input.clients.send).mock.calls
    .map(([frame]) => (frame as { payload: { messageId?: string; state?: string } }).payload)
    .filter((payload) => payload.messageId === MESSAGE_ID).map((payload) => payload.state)
  const submitted = () => calls.filter((call) => call.startsWith('submit'))
  /** The box known empty: a turn ran in it, and nothing was put there since. */
  const known = (agentId: string) => { inputs.input.onTurnStarted(agentId, 'an earlier ask'); inputs.input.onTurnEnded(agentId) }
  return { inputs, onKey, slow, moveGate, streams, open, message, told, submitted, known, capture, written, setPane: (next: string) => { pane = next } }
}

const rule = '─'.repeat(80)
const claude = (box: string) => ['', '⏺ Done.', '', rule, `❯ ${box}`, rule, '  ? for shortcuts', ''].join('\n')
// Claude Code 2.1 on a real 80-column pane, its box holding the picture the phone put (Tester03's capture, made-up words).
const capture = readFileSync(new URL('../engines/claude/__fixtures__/picture-row-80x30.txt', import.meta.url), 'utf8').split('\n')
const row = capture.findIndex((line) => line.includes('[Image #1]'))
const realPicture = ['', '⏺ Done.', '', capture[row - 1], capture[row], capture[row + 1], '  ? for shortcuts', ''].join('\n')
const codexIdle = readFileSync(new URL('../engines/codex/__fixtures__/codex-0.175.0-draft-100x30.txt', import.meta.url), 'utf8')
const codex = (box: string) => codexIdle.replace('fix the login bug', box)
const codexEmpty = readFileSync(new URL('../engines/codex/__fixtures__/codex-0.175.0-idle-100x30.txt', import.meta.url), 'utf8')
const stopWorking = readFileSync(new URL('../engines/codex/__fixtures__/stop-fresh-working-answer-0.180.0-80x24.txt', import.meta.url), 'utf8')
const permission = readFileSync(new URL('../engines/claude/__fixtures__/permission-access-alone-2.1.357-80x30.txt', import.meta.url), 'utf8')

/** Tester03's five: the agent, what the app put, and the pane once it is in the box. */
const CASES: Array<[name: string, agentId: string, puts: Put[], pane: string]> = [
  ['claude, real picture row', 'a1', ['picture'], realPicture],
  ['claude, two pictures', 'a1', ['picture', 'picture'], claude('[Image #1] [Image #2] ')],
  ['claude, a file path', 'a1', ['file'], claude(`${PATH} `)],
  ['codex, a picture', 'cx', ['picture'], codex('[Image #1] ')],
  ['codex, a file path', 'cx', ['file'], codex(`${PATH} `)],
]

describe.each(['phone', 'desktop'] as const)('what the %s puts in the box, then its message', (app) => {
  beforeEach(() => {
    vi.useFakeTimers()
    for (const level of ['log', 'warn', 'error', 'info'] as const) vi.spyOn(console, level).mockImplementation(() => {})
    vi.mocked(writePasteImageFile).mockReset().mockResolvedValue('/tmp/made-up/paste.png')
    vi.mocked(writePasteDropFile).mockReset().mockResolvedValue(PATH)
    vi.mocked(writeImageToOsClipboard).mockReset().mockResolvedValue({ state: 'written' })
  })
  let run: ReturnType<typeof world> | undefined
  afterEach(async () => {
    for (const agentId of agents.keys()) run?.inputs.input.forget(agentId)
    await run?.streams.stop()
    run = undefined
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  /** The message, sent once the box holds [pane], and what came of it once it would have been typed or told to wait. */
  const send = async (agentId: string, pane: string) => {
    run!.setPane(pane)
    run!.message(app, agentId)
    await vi.advanceTimersByTimeAsync(3_000)
  }

  describe.each(CASES)('%s', (_name, agentId, puts, pane) => {
    it('marked by this client, it goes once, with them', async () => {
      run = world()
      run.known(agentId)
      const terminal = await run.open(app, agentId)
      for (const put of puts) await terminal.put(put)
      await send(agentId, pane)
      expect(run.submitted()).toEqual([`submit ${agentId} ${CONTENT}`])
      expect(run.told()).not.toContain('waiting')
    })

    it('by another client, it waits', async () => {
      run = world()
      run.known(agentId)
      const terminal = await run.open(other(app), agentId)
      for (const put of puts) await terminal.put(put)
      await send(agentId, pane)
      expect(run.submitted()).toEqual([])
      expect(run.told()).toEqual(['waiting'])
    })
  })

  it('empty box', async () => {
    run = world()
    run.known('a1')
    await run.open(app, 'a1')
    await send('a1', claude(''))
    expect(run.submitted()).toEqual([`submit a1 ${CONTENT}`])
    expect(run.told()).not.toContain('waiting')
  })

  // The app's own picture, then a person's pasted with no mark in another terminal: the box is not the app's alone.
  it('its picture, then an unmarked one', async () => {
    run = world()
    run.known('a1')
    await (await run.open(app, 'a1')).put('picture')
    await (await run.open(other(app), 'a1')).pastePicture()
    await send('a1', claude('[Image #1] [Image #2] '))
    expect(run.submitted()).toEqual([])
    expect(run.told()).toEqual(['waiting'])
  })

  // Typed by hand in this app's own terminal: a person's draft, which no mark claims.
  it('a typed draft', async () => {
    run = world()
    run.known('a1')
    const terminal = await run.open(app, 'a1')
    await terminal.type('look in the notes')
    await send('a1', claude('look in the notes'))
    expect(run.submitted()).toEqual([])
    expect(run.told()).toEqual(['waiting'])
  })

  // The person's keys since the box was last known empty, and gone from it again: Enter on a permission, a letter taken back.
  // The box is read two seconds after the last of them (lib/sessionInput.ts `lookAtBox`), and
  // is the app's alone from there.
  describe('after keys in the pane', () => {
    /** The keys typed in this app's terminal, landed [ago] ms before what the app puts, the box then reading [box].
     *  [marks]: an app that marks its puts is in use there. */
    const typed = async (keys: string[], { agentId = 'a1', box, ago = 2_000, marks = true }: { agentId?: string; box?: string; ago?: number; marks?: boolean } = {}) => {
      run = world()
      run.known(agentId)
      if (marks) { run.inputs.input.appPut(agentId, KEY[app]); run.known(agentId) }
      run.setPane(box ?? (agentId === 'cx' ? codexEmpty : claude('')))
      const terminal = await run.open(app, agentId)
      for (const key of keys) await terminal.type(key)
      await vi.advanceTimersByTimeAsync(ago)
      run.capture.mockClear()
      return terminal
    }
    /** The box being read, after Enter: [answer] ends that read. */
    const reading = async () => {
      const terminal = await typed(['\r'], { ago: 1_990 })
      let answer: (pane: string) => void = () => {}
      run!.capture.mockImplementationOnce(() => new Promise((done) => { answer = done }))
      await vi.advanceTimersByTimeAsync(10)
      expect(run!.capture).toHaveBeenCalledTimes(1)
      return { terminal, answer: (pane: string) => answer(pane) }
    }
    const goes = (agentId = 'a1') => {
      expect(run!.submitted()).toEqual([`submit ${agentId} ${CONTENT}`])
      expect(run!.told()).not.toContain('waiting')
    }
    const waits = () => {
      expect(run!.submitted()).toEqual([])
      expect(run!.told()).toEqual(['waiting'])
    }

    describe.each(CASES)('%s', (_name, agentId, puts, pane) => {
      it.each([['Enter on a permission', ['\r']], ['a letter taken back', ['a', '\x7f']]])('%s: it goes once, with them', async (_keys, keys) => {
        const terminal = await typed(keys, { agentId })
        for (const put of puts) await terminal.put(put)
        await send(agentId, pane)
        goes(agentId)
      })
    })

    it('a letter still in the box: it waits', async () => {
      const terminal = await typed(['a'], { box: claude('a') })
      await terminal.put('picture')
      await send('a1', claude('a[Image #1] '))
      waits()
    })

    it('a letter typed too shortly before for the box to be read: it waits', async () => {
      const terminal = await typed(['a'], { ago: 1_990 })
      await terminal.put('picture')
      await send('a1', claude('a[Image #1] '))
      waits()
    })

    it('a letter typed while the box is read: it waits', async () => {
      const { terminal, answer } = await reading()
      await terminal.put('picture')
      await terminal.type('a')
      answer(claude(''))
      await send('a1', claude('[Image #1] a'))
      waits()
    })

    it('words in the box with a permission over them as it is read: it waits', async () => {
      const terminal = await typed(['a'], { box: permission })
      await terminal.put('picture')
      await send('a1', claude('a[Image #1] '))
      waits()
    })

    // Codex's async questions wait beside the box, which stays seen.
    it('no saved screen of a question or a permission reads as an empty box', async () => {
      for (const [engine, name] of [['claude', /^(permission|question|low)-.*\.txt$/], ['codex', /^(?!async-question).*(low|approval|question).*\.txt$/]] as const) {
        const dir = new URL(`../engines/${engine}/__fixtures__/`, import.meta.url), files = readdirSync(dir).filter((file) => name.test(file))
        expect(files.length).toBeGreaterThan(20)
        const empty = []
        for (const file of files) if (boxEmpty((await readInlineScreen({ engine, sessionId: 's1' } as never, readFileSync(new URL(file, dir), 'utf8')))!)) empty.push(file)
        expect(empty).toEqual([])
      }
    })

    it.each([['no capture', null], ['a dialog', 'dialog'], ['no prompt row', 'an unknown screen']])('the box can\'t be read, %s: it waits', async (_why, box) => {
      const terminal = await typed(['\r'], { ago: 1_990 })
      run!.capture.mockResolvedValueOnce(box === 'dialog' ? permission : box)
      await vi.advanceTimersByTimeAsync(10)
      await terminal.put('picture')
      await send('a1', claude('[Image #1] '))
      waits()
    })

    it('a read that never ends: it waits', async () => {
      const { terminal } = await reading()
      await terminal.put('picture')
      await send('a1', claude('[Image #1] '))
      waits()
    })

    it('another app\'s put while the box is read: it waits', async () => {
      const { terminal, answer } = await reading()
      await terminal.put('picture')
      await (await run!.open(other(app), 'a1')).put('picture')
      answer(claude(''))
      await send('a1', claude('[Image #1] [Image #2] '))
      waits()
    })

    it('a second permission up as the box is read, and answered by an Enter too: it goes', async () => {
      const terminal = await typed(['\r'], { box: permission })
      await terminal.type('\r')
      run!.setPane(claude(''))
      await vi.advanceTimersByTimeAsync(2_000)
      await terminal.put('picture')
      await send('a1', claude('[Image #1] '))
      goes()
    })

    it('puts and keys land at once and in order, the box being read or not', async () => {
      const { terminal, answer } = await reading()
      run!.written.length = 0
      await terminal.put('file')
      await terminal.type('b')
      await terminal.put('file')
      expect(run!.written).toEqual([PATH, 'b', PATH])
      answer(claude(''))
    })

    it('one read, two seconds after the last of many keys, and none for a put or a key of the agent\'s gone', async () => {
      const terminal = await typed(['a', '\x7f'], { ago: 1_500 })
      await terminal.type('b')
      await terminal.type('\x7f')
      await vi.advanceTimersByTimeAsync(1_990)
      expect(run!.capture).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(10)
      expect(run!.capture).toHaveBeenCalledTimes(1)
      await terminal.put('picture')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(run!.capture).toHaveBeenCalledTimes(1)
      await terminal.type('\r')
      run!.inputs.input.forget('a1')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(run!.capture).toHaveBeenCalledTimes(1)
    })

    it('no app that marks its puts in use: the box is never read for its keys', async () => {
      const terminal = await typed(['a', '\x7f'], { marks: false })
      await terminal.pastePicture()
      await terminal.type('b')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(run!.capture).not.toHaveBeenCalled()
    })

    // What the person put in is told as it comes, and lands later: until it has, and is drawn, a box read empty says nothing.
    describe('of theirs still on its way as the app puts: it waits', () => {
      const slowClipboard = (ms: number) =>
        vi.mocked(writeImageToOsClipboard).mockImplementationOnce(() => new Promise((done) => setTimeout(() => done({ state: 'written' }), ms)))

      it('a letter held while the agent changes host', async () => {
        const terminal = await typed([])
        run!.moveGate.hold('a1')
        await terminal.type('a')
        await vi.advanceTimersByTimeAsync(5_000)
        await terminal.put('file')
        await run!.moveGate.release('a1')
        expect(run!.written).toEqual(['a', PATH])
        await send('a1', claude(`a${PATH} `))
        waits()
      })

      it('a letter held while the agent changed host, just let in', async () => {
        const terminal = await typed([])
        run!.moveGate.hold('a1')
        await terminal.type('a')
        await vi.advanceTimersByTimeAsync(5_000)
        await run!.moveGate.release('a1')
        await terminal.put('file')
        await send('a1', claude(`a${PATH} `))
        waits()
      })

      // The hold gives back one write at a time: a message that waits for the box is no longer one of them.
      it.each([['a message', 1], ['two messages', 2]] as const)('letters held while the agent changes host, then %s: what they typed after goes in', async (_name, messages) => {
        const terminal = await typed([])
        run!.moveGate.hold('a1')
        await terminal.type('fix the')
        run!.setPane(claude('fix the'))
        run!.message(app, 'a1')
        if (messages === 2) run!.inputs.messageRequest({ agentId: 'a1', content: 'and this', messageId: MESSAGE_ID.replace('b7', 'c8'), marksPuts: true }, () => {}, KEY[app])
        await terminal.type(' login')
        let released = false
        void run!.moveGate.release('a1').then(() => { released = true })
        await vi.advanceTimersByTimeAsync(3_000)
        expect({ released, written: run!.written, told: run!.told() }).toEqual({ released: true, written: ['fix the', ' login'], told: ['waiting'] })
        // Cleared by hand, the message goes, once.
        run!.setPane(claude(''))
        await vi.advanceTimersByTimeAsync(10_000)
        expect(run!.submitted().filter((call) => call.endsWith(CONTENT))).toHaveLength(1)
      })

      // Its Enter empties the box; the turn of it is told of after the message is typed there.
      it('sent with Enter, its turn told of late: the message goes once, and is told sent', async () => {
        const terminal = await typed([])
        run!.setPane(claude('fix the login'))
        await terminal.type('fix the login')
        await vi.advanceTimersByTimeAsync(2_500)
        run!.message(app, 'a1')
        await vi.advanceTimersByTimeAsync(2_000)
        expect(run!.told()).toEqual(['waiting'])
        await terminal.type('\r')
        run!.setPane(claude(''))
        await vi.advanceTimersByTimeAsync(3_000)
        run!.inputs.input.onTurnStarted('a1', 'fix the login')
        await vi.advanceTimersByTimeAsync(100)
        expect({ submitted: run!.submitted(), told: run!.told() }).toEqual({ submitted: [`submit a1 ${CONTENT}`], told: ['waiting', 'sent'] })
      })

      it.each([['Ctrl+U', '\x15'], ['Option+Backspace', '\x1b\x7f']])('cleared by %s held down: the message goes a second after the last of it, once', async (_key, held) => {
        const terminal = await typed([])
        run!.setPane(claude('fix the login'))
        await terminal.type('fix the login')
        await vi.advanceTimersByTimeAsync(2_500)
        run!.message(app, 'a1')
        await vi.advanceTimersByTimeAsync(2_000)
        run!.setPane(claude(''))
        for (let at = 0; at < 40; at++) {
          await terminal.type(held)
          await vi.advanceTimersByTimeAsync(100)
        }
        expect(run!.submitted()).toEqual([])
        await vi.advanceTimersByTimeAsync(2_000)
        expect(run!.submitted()).toEqual([`submit a1 ${CONTENT}`])
      })

      it('typed on and on, and a Stop: the message is told of it at once', async () => {
        const terminal = await typed([])
        run!.setPane(claude('fix the login'))
        await terminal.type('fix the login')
        await vi.advanceTimersByTimeAsync(2_500)
        run!.message(app, 'a1')
        await vi.advanceTimersByTimeAsync(2_000)
        void run!.inputs.input.cancel('a1', async () => false)
        for (let at = 0; at < 15; at++) {
          await terminal.type('x')
          await vi.advanceTimersByTimeAsync(200)
        }
        expect({ submitted: run!.submitted(), told: run!.told() }).toEqual({ submitted: [], told: ['waiting', 'refused'] })
      })

      it('a picture of theirs, being saved or not drawn yet', async () => {
        const terminal = await typed([])
        slowClipboard(3_000)
        const saved = terminal.pastePicture()
        await vi.advanceTimersByTimeAsync(3_100)
        await saved
        await terminal.put('file')
        await send('a1', claude(`[Image #1] ${PATH} `))
        waits()
      })

    })

    it.each([['up', '\x1b[A'], ['down, as an application is sent it', '\x1bOB'], ['right, which may take a suggestion', '\x1b[C']])('words brought into the box with the arrow %s, after the read: it waits', async (_key, key) => {
      const terminal = await typed(['\r'])
      await terminal.put('file')
      await terminal.type(key)
      await send('a1', claude(`my own words ${PATH} `))
      waits()
    })

    it('an arrow, or a scroll sent as one, beside the app\'s put in a box known empty before any key: it goes', async () => {
      run = world()
      run.known('a1')
      const terminal = await run.open(app, 'a1')
      await terminal.put('picture')
      await terminal.type('\x1b[B')
      await send('a1', claude('[Image #1] '))
      goes()
    })

    it('a scroll sent as arrows beside the put, after a message typed since the keys left the box: it goes', async () => {
      const terminal = await typed([])
      run!.inputs.input.onTurnStarted('a1', 'their ask')
      await terminal.type('\r')
      await vi.advanceTimersByTimeAsync(2_500)
      await send('a1', claude(''))
      await terminal.put('picture')
      await terminal.type('\x1b[B')
      run!.setPane(claude('[Image #1] '))
      run!.inputs.messageRequest({ agentId: 'a1', content: 'and this', messageId: 'c7e23ec2-9af1-4c3e-8d0a-0d8f1c2b3a45', marksPuts: true }, () => {}, KEY[app])
      await vi.advanceTimersByTimeAsync(3_000)
      expect(run!.submitted()).toEqual([`submit a1 ${CONTENT}`, 'submit a1 and this'])
    })

    it('their own prompt a Stop put back beside the put, after the read: it waits', async () => {
      const terminal = await typed([])
      run!.inputs.input.onTurnStarted('a1', 'my own words')
      await terminal.type('\r')
      await vi.advanceTimersByTimeAsync(2_000)
      await terminal.put('file')
      run!.inputs.input.onTurnEnded('a1', false, true)
      await send('a1', claude(`my own words${PATH} `))
      waits()
    })

    // An engine puts back in the box what it had queued too, not only the prompt that began the turn.
    describe('their words queued into the turn of an app\'s message, put back beside the put: it waits', () => {
      const queued = async () => {
        run = world()
        run.known('cx')
        run.setPane(codexEmpty)
        const terminal = await run.open(app, 'cx')
        run.message(app, 'cx')
        await vi.advanceTimersByTimeAsync(300)
        run.inputs.input.onTurnStarted('cx', CONTENT)
        await terminal.type('do X\r')
        await vi.advanceTimersByTimeAsync(2_500)
        await terminal.put('picture')
        await vi.advanceTimersByTimeAsync(500)
      }
      const second = async (pane: string) => {
        const before = run!.submitted().length
        run!.setPane(pane)
        run!.inputs.messageRequest({ agentId: 'cx', content: 'and this', messageId: 'c7e23ec2-9af1-4c3e-8d0a-0d8f1c2b3a45', marksPuts: true }, () => {}, KEY[app])
        await vi.advanceTimersByTimeAsync(3_000)
        expect(run!.submitted().slice(before)).toEqual([])
      }

      it('after a No', async () => {
        await queued()
        run!.inputs.input.onTurnEnded('cx', false, true)
        await vi.advanceTimersByTimeAsync(3_000)
        await second(codex('do X[Image #1] '))
      })

      it('after a Stop whose end is never told', async () => {
        await queued()
        const box = codex('do X[Image #1] ')
        run!.setPane(stopWorking)
        run!.onKey.now = () => run!.setPane(box)
        const stopped = run!.inputs.input.cancel('cx', async () => false)
        await vi.advanceTimersByTimeAsync(8_000)
        await stopped
        await second(box)
      })
    })

    it('their own prompt drawn back a moment after a put that came as the turn was told stopped: it waits', async () => {
      const terminal = await typed([])
      run!.inputs.input.onTurnStarted('a1', 'my own words')
      await terminal.type('\r')
      await vi.advanceTimersByTimeAsync(3_000)
      run!.inputs.input.onTurnEnded('a1', false, true)
      await vi.advanceTimersByTimeAsync(50)
      await terminal.put('file')
      await send('a1', claude(`my own words${PATH} `))
      waits()
    })

    it('an earlier prompt brought back while the engine unwraps the record of a turn: it waits', async () => {
      const terminal = await typed([])
      const { input } = run!.inputs
      input.onTurnStarted('a1', 'one more')
      run!.inputs.messageRequest({ agentId: 'a1', content: 'queued', messageId: 'c7e23ec2-9af1-4c3e-8d0a-0d8f1c2b3a45', marksPuts: true }, () => {}, KEY[app])
      await vi.advanceTimersByTimeAsync(2_000)
      await terminal.type('\r')
      await vi.advanceTimersByTimeAsync(2_500)
      await terminal.put('file')
      await vi.advanceTimersByTimeAsync(500)
      input.onTurnEnded('a1')
      run!.slow.echo = 100
      input.onTurnStarted('a1', '<pasted_content id="1c18">\nqueued\n</pasted_content id="1c18">')
      await vi.advanceTimersByTimeAsync(20)
      await terminal.type('\x1b[A')
      await vi.advanceTimersByTimeAsync(500)
      run!.slow.echo = 0
      const before = run!.submitted().length
      await send('a1', claude(`my own words${PATH} `))
      expect(run!.submitted().slice(before)).toEqual([])
    })

    // A terminal attached outside Harness: its keys are never told.
    describe('puts sent there by an Enter not seen', () => {
      it('then words typed there: the next message waits', async () => {
        const terminal = await typed([])
        await terminal.put('picture')
        run!.inputs.input.onTurnStarted('a1', '[Image #1]')
        await vi.advanceTimersByTimeAsync(500)
        run!.inputs.input.onTurnEnded('a1')
        await send('a1', claude('fix the'))
        waits()
      })

      it('another app\'s: this app\'s own put goes with its message', async () => {
        await typed([])
        run!.inputs.input.appPut('a1', KEY[other(app)])
        await vi.advanceTimersByTimeAsync(1_000)
        run!.inputs.input.onTurnStarted('a1', `${PATH} look at it`)
        await vi.advanceTimersByTimeAsync(500)
        run!.inputs.input.onTurnEnded('a1')
        run!.inputs.input.appPut('a1', KEY[app])
        await vi.advanceTimersByTimeAsync(100)
        await send('a1', claude(`${PATH} `))
        goes()
      })
    })

    it('the puts of two apps while the engine unwraps the record of a turn: it waits', async () => {
      await typed([])
      const { input } = run!.inputs
      await send('a1', claude(''))
      run!.slow.echo = 100
      input.onTurnStarted('a1', `<pasted_content id="1c18">\n${CONTENT}\n</pasted_content id="1c18">`)
      await vi.advanceTimersByTimeAsync(20)
      for (const from of [app, other(app), app]) await (await run!.open(from, 'a1')).put('picture')
      await vi.advanceTimersByTimeAsync(500)
      run!.slow.echo = 0
      run!.setPane(claude('[Image #1] [Image #2] [Image #3] '))
      run!.inputs.messageRequest({ agentId: 'a1', content: 'and this', messageId: 'c7e23ec2-9af1-4c3e-8d0a-0d8f1c2b3a45', marksPuts: true }, () => {}, KEY[app])
      await vi.advanceTimersByTimeAsync(3_000)
      expect(run!.submitted()).toEqual([`submit a1 ${CONTENT}`])
    })
  })
})
