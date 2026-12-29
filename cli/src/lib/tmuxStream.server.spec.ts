/**
 * A terminal window opens on its own agent's pane alone. A tmux server that ends takes its panes with it, and the next
 * one numbers its own from %0 again, so the number alone can name another agent's pane: the control client asks which
 * server it is attached to before anything else, and shows, sizes and types nothing until the answer is the right one.
 * The same against a real tmux: terminalServerReplaced.spec.ts.
 */
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TmuxBackend } from './tmuxBackend.js'
import { assumeTmuxVersion, resetTmuxVersionCache, type TmuxVersion } from './tmuxVersion.js'

vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: vi.fn(),
  spawn: vi.fn(),
}))

afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
  resetTmuxVersionCache()
})

const ASKED = `display-message -p '#{pid}:#{start_time}'`
const META = '$1|@1|1|80|24|80|24|0|0|0|1|0|0|0|0|0'
const EARLY = '%output %1 early\r\n'

/** A control client attached to the server that says [says] (`null` never answers, `error` refuses), and what it was sent.
 *  [refuses]: the commands its server answers with an error. [attachAfter]: how late it answers the attach, in ms. */
function controlClient({ says, version = { major: 3, minor: 7 }, refuses = [], attachAfter = 0 }: { says: string | null | 'error'; version?: TmuxVersion; refuses?: string[]; attachAfter?: number }) {
  assumeTmuxVersion(version)
  const sent: string[] = [], writes: string[] = [], ran: string[][] = []
  const child = new EventEmitter() as {
    -readonly [K in keyof ChildProcessWithoutNullStreams]: ChildProcessWithoutNullStreams[K]
  }
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.exitCode = null
  child.signalCode = null
  let command = 1
  const gone = () => { if (child.exitCode === null) { child.exitCode = 0; child.emit('close', 0) } }
  child.kill = () => { gone(); return true }
  child.stdin = new Writable({
    write(chunk, _encoding, callback) {
      writes.push(chunk.toString())
      const lines = chunk.toString().split('\n').filter((line: string) => line.length > 0)
      sent.push(...lines)
      const numbers = lines.map(() => command++)
      setImmediate(() => {
        callback()
        for (const [index, line] of lines.entries()) {
          if (line.startsWith('detach-client')) { gone(); return }
          if (line === ASKED && says === null) return
          const failed = (line === ASKED && says === 'error') || refuses.some((start) => line.startsWith(start))
          const body = line === ASKED ? `${says}\n` : line.startsWith('display-message') ? `${META}\n` : ''
          // Output on both sides of the answer's start, in the same read.
          const before = line === ASKED ? EARLY : ''
          child.stdout.emit('data', Buffer.from(`${before}%begin 1 ${numbers[index]} 0\n${failed ? 'no\n' : body}%${failed ? 'error' : 'end'} 1 ${numbers[index]} 0\n`))
        }
      })
    },
  })
  vi.mocked(execFile).mockImplementation(((...args: unknown[]) => {
    ran.push(args[1] as string[]);
    (args.at(-1) as (error: null, stdout: string, stderr: string) => void)(null, `${META}|${probed}\n`, '')
    return Object.assign(new EventEmitter(), { stdin: new PassThrough(), kill: () => true })
  }) as unknown as typeof execFile)
  vi.mocked(spawn).mockImplementation(((_file: string, args: string[]) => {
    // `load-buffer` reads its text on stdin, in a process of its own.
    if (args[0] !== '-C') {
      ran.push(args)
      const loading = Object.assign(new EventEmitter(), { stdin: new PassThrough(), kill: () => true })
      setImmediate(() => loading.emit('close', 0))
      return loading
    }
    setImmediate(() => {
      child.emit('spawn')
      const attach = () => child.stdout.emit('data', Buffer.from(`${EARLY}%begin 1 0 0\n%end 1 0 0\n${EARLY}`))
      if (attachAfter) setTimeout(attach, attachAfter)
      else setImmediate(attach)
    })
    return child
  }) as unknown as typeof spawn)
  return { child, sent, writes, ran, print: (text: string) => child.stdout.emit('data', Buffer.from(`%output %1 ${text}\r\n`)) }
}

/** What the server says when it is asked for the pane before a client attaches: the pane's own, unless a case says else. */
let probed = ''
const shown: string[] = []
afterEach(() => { shown.length = 0 })
const open = (server: string | undefined, readOnly = false, size = { cols: 100, rows: 30 }, before = server) => (probed = before ?? '', new TmuxBackend()).openStream(
  { backend: 'tmux', paneId: '%1' }, { engine: 'claude', ...(server ? { server } : {}) }, size,
  { onData: (bytes) => { shown.push(Buffer.from(bytes).toString()) }, onClose: () => {} }, readOnly)
const REFUSED = { state: 'failed', reason: 'TERMINAL_RUNTIME_UNAVAILABLE' }
/** Nothing but questions: no size, no key, no paste. */
const ASKS_ONLY = /^(display-message -p |detach-client)/

describe('a terminal window on the server its agent\'s pane is on', () => {
  it.each([
    ['another server', '20:1766000000'],
    ['another server given the same pid', '10:1766000999'],
    ['no server it can name', ''],
    ['an error', 'error'],
  ])('opens, sizes and shows nothing when the answer is %s, to type in or to watch', async (_, says) => {
    for (const readOnly of [false, true]) {
      const client = controlClient({ says })
      expect(await open('10:1766000000', readOnly)).toEqual(REFUSED)
      expect(client.sent[0]).toBe(ASKED)
      expect(client.sent.filter((line) => !ASKS_ONLY.test(line))).toEqual([])
      expect(client.child.exitCode).toBe(0)
      client.print('late')
      expect(shown).toEqual([])
    }
  })

  it.each([false, true])('opens nothing when the server never answers (read only: %s)', async (readOnly) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const client = controlClient({ says: null })
    const opening = open('10:1766000000', readOnly)
    let opened: unknown
    void opening.then((result) => { opened = result })
    await vi.waitFor(() => expect(client.sent).toContain(ASKED))
    for (let second = 0; second < 5 && !opened; second++) await vi.advanceTimersByTimeAsync(1_000)
    expect(await opening).toEqual(REFUSED)
    await vi.waitFor(() => expect(client.child.exitCode).toBe(0))
    expect(client.sent.filter((line) => !ASKS_ONLY.test(line))).toEqual([])
    expect(shown).toEqual([])
  })

  it.each([false, true])('waits for an attach that is answered late, and not for one that is not in 3 s (read only: %s)', async (readOnly) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    for (const [attachAfter, opens] of [[2_500, true], [60_000, false]] as const) {
      const client = controlClient({ says: '10:1766000000', attachAfter })
      const opening = open('10:1766000000', readOnly)
      let opened: Awaited<typeof opening> | undefined
      void opening.then((result) => { opened = result })
      await vi.waitFor(() => expect(spawn).toHaveBeenCalled())
      for (let step = 0; step < 16 && !opened; step++) await vi.advanceTimersByTimeAsync(250)
      if (!opens) {
        expect(opened).toEqual(REFUSED)
        expect(client.sent.filter((line) => !ASKS_ONLY.test(line))).toEqual([])
      } else if (opened?.state !== 'succeeded') throw new Error(opened?.reason ?? 'still waiting')
      else await opened.value.close()
      vi.mocked(spawn).mockClear()
    }
  })

  it('attaches no client for a pane whose server it does not know, nor to a server seen to be another', async () => {
    controlClient({ says: '10:1766000000' })
    expect(await open(undefined, false, undefined, '10:1766000000')).toEqual(REFUSED)
    // An attach alone makes the pane's window the current one of its session, on whoever's server that is.
    for (const other of ['20:1766000000', '10:1766000999', '']) expect(await open('10:1766000000', false, undefined, other)).toEqual(REFUSED)
    expect(spawn).not.toHaveBeenCalled()
  })

  it.each([
    ['3.7', { major: 3, minor: 7 }],
    // No client flags before 3.2, no pane options before 3.0, no resize-window before 2.9.
    ['3.1', { major: 3, minor: 1 }],
    ['2.7', { major: 2, minor: 7 }],
  ])('refuses another server and opens its own on tmux %s', async (_, version) => {
    const other = controlClient({ says: '20:1766000000', version })
    expect(await open('10:1766000000')).toEqual(REFUSED)
    expect(other.sent.filter((line) => !ASKS_ONLY.test(line))).toEqual([])
    vi.resetAllMocks()
    const own = controlClient({ says: '10:1766000000', version })
    const opened = await open('10:1766000000')
    if (opened.state !== 'succeeded') throw new Error(opened.reason)
    expect(own.sent.filter((line) => /^(resize-window|refresh-client)/.test(line))).toHaveLength(1)
    await opened.value.close()
  })

  it('compares the pid alone where neither side has a start, never where one has', async () => {
    controlClient({ says: '10:' })
    const opened = await open('10')
    if (opened.state !== 'succeeded') throw new Error(opened.reason)
    await opened.value.close()
    for (const [known, says] of [['10', '11:'], ['10:1766000000', '10:'], ['10', '10:1766000000']] as const) {
      controlClient({ says })
      expect(await open(known)).toEqual(REFUSED)
    }
  })

  it('shows no byte printed before the answer, and every byte after the window opened', async () => {
    const client = controlClient({ says: '10:1766000000' })
    const opened = await open('10:1766000000')
    if (opened.state !== 'succeeded') throw new Error(opened.reason)
    expect(shown).toEqual([])
    client.print('after')
    expect(shown.join('')).toBe('after')
    // The first keyframe is a capture asked for after the answer, so it holds what was printed before it.
    opened.value.beginSnapshot()
    expect((await opened.value.snapshot()).state).toBe('succeeded')
    expect(client.sent.findIndex((line) => line.startsWith('capture-pane'))).toBeGreaterThan(client.sent.indexOf(ASKED))
    await opened.value.close()
  })

  it('asks in the write that asks for the pane\'s size, so an open waits for no more answers than before', async () => {
    const client = controlClient({ says: '10:1766000000' })
    const opened = await open('10:1766000000', false, { cols: 80, rows: 24 })
    if (opened.state !== 'succeeded') throw new Error(opened.reason)
    expect(client.writes).toHaveLength(1)
    await opened.value.close()
  })
})

describe('a paste into an open window', () => {
  const pasted = async (refuses: string[] = []) => {
    const client = controlClient({ says: '10:1766000000', refuses })
    const opened = await open('10:1766000000')
    if (opened.state !== 'succeeded') throw new Error(opened.reason)
    client.ran.length = 0
    const result = await opened.value.pasteRaw('clipboard')
    const key = opened.value.writeRaw(Buffer.from('x'))
    await key
    await opened.value.close()
    return { client, result, commands: client.ran.map(([name]) => name) }
  }

  it('pastes through the window\'s own client, which no other server hears, and before the keys typed after it', async () => {
    const { client, result, commands } = await pasted()
    expect(result.state).toBe('succeeded')
    expect(commands).toEqual(['load-buffer'])
    const at = client.sent.findIndex((line) => /^paste-buffer -t %1 -b machinemsg-\d+-\d+ -p -d$/.test(line))
    expect(at).toBeGreaterThan(0)
    expect(client.sent.findIndex((line) => line.startsWith('send-keys'))).toBeGreaterThan(at)
    expect(client.sent.join('\n')).not.toContain('clipboard')
  })

  it('deletes the text where it was loaded when that was another server, and pastes nothing', async () => {
    const { client, result, commands } = await pasted(['paste-buffer'])
    expect(result.state).toBe('failed')
    expect(commands).toEqual(['load-buffer', 'delete-buffer'])
    const [load, del] = client.ran
    expect(del.at(-1)).toBe(load[load.indexOf('-b') + 1])
  })
})
