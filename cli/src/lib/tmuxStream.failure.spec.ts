import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TmuxControlStream } from './tmuxStream.js'

vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: vi.fn(),
  spawn: vi.fn(),
}))

afterEach(() => vi.resetAllMocks())

function controlClient() {
  const metadata = '$1|@1|1|80|24|80|24|0|0|0|1|0|0|0|0|0\n'
  const child = new EventEmitter() as {
    -readonly [K in keyof ChildProcessWithoutNullStreams]: ChildProcessWithoutNullStreams[K]
  }
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.exitCode = null
  child.signalCode = null
  let failed = false
  let command = 1
  const exit = () => {
    if (child.exitCode != null) return
    child.exitCode = 0
    child.emit('close', 0)
  }
  child.kill = () => { exit(); return true }
  child.stdin = new Writable({
    write(chunk, _encoding, callback) {
      const number = command++
      setImmediate(() => {
        if (failed) {
          // A dead control client's pipe reports this asynchronously, outside
          // any try/catch around stdin.write().
          callback(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
          setImmediate(exit)
          return
        }
        callback()
        if (chunk.toString().startsWith('detach-client')) { exit(); return }
        // A write can carry two commands: which server, and the pane's size.
        const answers = chunk.toString().trim().split('\n').map((line: string, index: number) =>
          `%begin 1 ${number + index} 0\n${line.includes('#{start_time}') ? '10:1\n' : metadata}%end 1 ${number + index} 0\n`)
        command = number + answers.length
        child.stdout.emit('data', Buffer.from(answers.join('')))
      })
    },
  })
  vi.mocked(execFile).mockImplementation(((...args: unknown[]) => {
    const callback = args.at(-1) as (error: null, stdout: string, stderr: string) => void
    callback(null, `${metadata.trim()}|10:1\n`, '')
    return child
  }) as typeof execFile)
  vi.mocked(spawn).mockImplementation(() => {
    setImmediate(() => {
      child.emit('spawn')
      setImmediate(() => child.stdout.emit('data', Buffer.from('%begin 1 0 0\n%end 1 0 0\n')))
    })
    return child
  })
  return { breakPipe: () => { failed = true } }
}

describe('tmux control pipe failure', () => {
  for (const action of ['input', 'close'] as const) {
    it(`contains an asynchronous broken pipe during ${action}`, async () => {
      const client = controlClient()
      const onClose = vi.fn()
      const opened = await TmuxControlStream.open('%1', '10:1', { cols: 80, rows: 24 }, {
        onData: () => {}, onClose,
      })
      expect(opened.state).toBe('succeeded')
      if (opened.state !== 'succeeded') return
      client.breakPipe()
      if (action === 'input') {
        expect((await opened.value.writeRaw(Buffer.from('hello'))).state).not.toBe('succeeded')
      }
      await opened.value.close()
      expect(onClose).toHaveBeenCalledTimes(1)
    })
  }
})

// tmux tells a control client nothing of a respawn-pane but the new process's output (#5842): the backend tells the
// streams open on that pane, and those alone.
describe('a pane respawned in place', () => {
  it('tells the streams open on it, not those on another pane, nor one closed, nor a sink that does not ask', async () => {
    const open = async (paneId: string, onRespawn?: () => void) => {
      controlClient()
      const opened = await TmuxControlStream.open(paneId, '10:1', { cols: 80, rows: 24 }, { onData: () => {}, onClose: () => {}, ...(onRespawn ? { onRespawn } : {}) })
      if (opened.state !== 'succeeded') throw new Error(opened.reason)
      return opened.value
    }
    const told = { one: vi.fn(), other: vi.fn(), closed: vi.fn() }
    const one = await open('%1', told.one)
    const other = await open('%2', told.other)
    const closed = await open('%1', told.closed)
    const silent = await open('%1')
    await closed.close()
    TmuxControlStream.respawned('%1')
    expect([told.one.mock.calls.length, told.other.mock.calls.length, told.closed.mock.calls.length]).toEqual([1, 0, 0])
    for (const stream of [one, other, silent]) await stream.close()
    TmuxControlStream.respawned('%1')
    expect(told.one).toHaveBeenCalledTimes(1)
  })
})
