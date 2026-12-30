import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isMicHeld, watchMic } from './microphone.js'

/** What osascript would print, and what it was asked. */
const ran = (out: string) => {
  const calls: Array<{ file: string; args: readonly string[]; timeout: number }> = []
  return { calls, run: async (file: string, args: readonly string[], { timeout }: { timeout: number }) => { calls.push({ file, args, timeout }); return out } }
}

describe('whether another app has the computer\'s microphone', () => {
  it('on a Mac: CoreAudio says its default input runs for some app, read by osascript with no permission, within two seconds', async () => {
    const yes = ran('{"dev":89,"running":1}\n'), no = ran('{"dev":89,"running":0}\n')
    expect(await isMicHeld({ platform: 'darwin', run: yes.run })).toBe(true)
    expect(await isMicHeld({ platform: 'darwin', run: no.run })).toBe(false)
    expect(yes.calls).toEqual([{ file: '/usr/bin/osascript', args: ['-l', 'JavaScript', '-e', expect.stringContaining('AudioObjectGetPropertyData')], timeout: 2_000 }])
  })

  it('throws where the look gives no answer, so that Chief goes on as it would', async () => {
    await expect(isMicHeld({ platform: 'darwin', run: ran('{"dev":"err 560947818","running":null}').run })).rejects.toThrow()
    await expect(isMicHeld({ platform: 'darwin', run: ran('').run })).rejects.toThrow()
  })

  it('end to end, as the story sets it, and never the real one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'chief-mic-')), file = join(dir, 'microphone'), none = ran('{"dev":89,"running":1}')
    try {
      expect(await isMicHeld({ platform: 'darwin', run: none.run, file })).toBe(false)
      writeFileSync(file, 'held')
      expect(await isMicHeld({ platform: 'linux', run: none.run, file })).toBe(true)
      writeFileSync(file, '')
      expect(await isMicHeld({ platform: 'darwin', run: none.run, file })).toBe(false)
      expect(none.calls).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('on Linux: a source that runs, but not what the computer itself plays', async () => {
    const line = (name: string, state: string) => `57\t${name}\tPipeWire\ts16le 2ch 48000Hz\t${state}\n`
    const MIC = 'alsa_input.usb-Desk.analog-stereo', PLAYED = 'alsa_output.pci.analog-stereo.monitor'
    for (const [out, is] of [[line(PLAYED, 'RUNNING') + line(MIC, 'SUSPENDED'), false], [line(PLAYED, 'IDLE') + line(MIC, 'RUNNING'), true], [line('bluez_input.AA', 'RUNNING'), true], [line(MIC, 'IDLE'), false], ['', false]] as const) {
      const it = ran(out)
      expect(await isMicHeld({ platform: 'linux', run: it.run }), out).toBe(is)
      expect(it.calls).toEqual([{ file: 'pactl', args: ['list', 'short', 'sources'], timeout: 2_000 }])
    }
  })

  it('on Windows: a sound session that records, as Windows itself says; no word of it is not "free"', async () => {
    for (const [out, is] of [['0\r\n', false], ['1\r\n', true]] as const) {
      const it = ran(out)
      expect(await isMicHeld({ platform: 'win32', run: it.run })).toBe(is)
      expect(it.calls).toEqual([{ file: expect.stringMatching(/powershell\.exe$/i), args: expect.arrayContaining(['-NoProfile', '-EncodedCommand']), timeout: 10_000 }])
    }
    await expect(isMicHeld({ platform: 'win32', run: ran('').run })).rejects.toThrow('no answer')
  })

  it('is not known on another system: nothing is run', async () => {
    const none = ran('{"dev":89,"running":1}')
    await expect(isMicHeld({ platform: 'freebsd', run: none.run })).rejects.toThrow()
    expect(none.calls).toEqual([])
  })
})

describe('the microphone while a talk is on', () => {
  afterEach(() => { vi.useRealTimers() })
  /** The one osascript that stays, by hand. */
  const child = () => {
    const calls: Array<[file: string, args: readonly string[]]> = [], stdout = new EventEmitter()
    const its = Object.assign(new EventEmitter(), { stdout, kill: vi.fn(() => true) })
    return { calls, its, says: (text: string) => stdout.emit('data', Buffer.from(text)), run: (file: string, args: readonly string[]) => { calls.push([file, args]); return its } }
  }

  it('on a Mac: one osascript tells each change until it is stopped, and ends by itself without Chief', () => {
    const { calls, its, says, run } = child(), told: boolean[] = [], log = vi.fn()
    const stop = watchMic((is) => told.push(is), { platform: 'darwin', run, log, file: undefined })
    expect(calls).toEqual([['/usr/bin/osascript', ['-l', 'JavaScript', '-e', expect.stringContaining('getppid')]]])
    // A line may come in two halves, and two in one.
    says('0\n'); says('1'); says('\n0\n1\n'); says('err\n')
    expect(told).toEqual([false, true, false, true])
    stop()
    says('0\n'); its.emit('exit', null)
    expect([told.length, its.kill.mock.calls.length, log.mock.calls]).toEqual([4, 1, []])
  })

  it('goes on as it would where it cannot be watched, and says so once in the log', () => {
    const { its, run } = child(), told: boolean[] = [], log = vi.fn()
    watchMic((is) => told.push(is), { platform: 'darwin', run, log, file: undefined })
    its.emit('error', Object.assign(new Error('spawn /usr/bin/osascript'), { code: 'ENOENT' })); its.emit('exit', 1)
    expect([told, log.mock.calls]).toEqual([[], [['microphone: not watched in this talk']]])
  })

  it('on Linux: each word of a source\'s change is a look, one at a time, and the last of them is never missed', async () => {
    const { calls, its, says, run } = child(), told: boolean[] = [], log = vi.fn()
    const looks: Array<(out: string) => void> = [], source = (state: string) => `57\tmic\tPipeWire\ts16le\t${state}\n`
    const stop = watchMic((is) => told.push(is), { platform: 'linux', run, look: () => new Promise((done) => { looks.push(done) }), log, file: undefined })
    const lands = async (state: string) => { looks.at(-1)!(source(state)); await new Promise((done) => setImmediate(done)) }
    expect([calls, looks.length]).toEqual([[['pactl', ['subscribe']]], 1])
    await lands('SUSPENDED')
    says("Event 'change' on sink #41\nEvent 'new' on client #9\n")
    expect(looks).toHaveLength(1)
    says("Event 'change' on source #57\nEvent 'change' on source #57\nEvent 'change' on sour"); says("ce #57\n")
    expect(looks).toHaveLength(2)
    await lands('SUSPENDED')
    expect(looks).toHaveLength(3)
    await lands('RUNNING')
    expect([told, looks.length]).toEqual([[false, true], 3])
    stop()
    says("Event 'change' on source #57\n")
    expect([looks.length, its.kill.mock.calls.length, log.mock.calls]).toEqual([3, 1, []])
  })

  it('on Windows: one PowerShell stays and says each change, and is ended with the talk', () => {
    const { calls, its, says, run } = child(), told: boolean[] = []
    const stop = watchMic((is) => told.push(is), { platform: 'win32', run, log: () => {}, file: undefined })
    says('0\r\n1\r'); says('\n1\r\n0\r\n')
    stop()
    says('1\r\n')
    expect([told, calls.length, its.kill.mock.calls.length]).toEqual([[false, true, false], 1, 1])
    // Its script goes as one argument, which Windows holds to 32,767 characters with the rest of the line.
    expect(calls[0]![1].join(' ').length).toBeLessThan(16_000)
    expect(Buffer.from(calls[0]![1].at(-1)!, 'base64').toString('utf16le')).toContain(`Watch(${process.pid})`)
  })

  it('goes on as it would where a look fails, and says so once in the log', async () => {
    const { its, says, run } = child(), told: boolean[] = [], log = vi.fn()
    watchMic((is) => told.push(is), { platform: 'linux', run, look: async () => { throw new Error('no') }, log, file: undefined })
    await new Promise((done) => setImmediate(done))
    says("Event 'change' on source #57\n")
    await new Promise((done) => setImmediate(done))
    expect([told, log.mock.calls, its.kill.mock.calls.length]).toEqual([[], [['microphone: not watched in this talk']], 1])
  })

  it('runs nothing on another system', () => {
    const { calls, run } = child()
    watchMic(() => {}, { platform: 'freebsd', run, log: () => {}, file: undefined })()
    expect(calls).toEqual([])
  })

  it('end to end, as the story sets it, and never the real one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'chief-mic-')), file = join(dir, 'microphone'), told: boolean[] = [], { calls, run } = child()
    const stop = watchMic((is) => told.push(is), { platform: 'darwin', run, log: () => {}, file })
    try {
      await vi.waitFor(() => expect(told).toEqual([false]), { timeout: 5_000 })
      writeFileSync(file, 'held')
      await vi.waitFor(() => expect(told).toEqual([false, true]), { timeout: 5_000 })
      expect(calls).toEqual([])
    } finally { stop(); rmSync(dir, { recursive: true, force: true }) }
  })
})
