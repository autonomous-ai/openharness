import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { watchDesk } from './desk.js'

describe('when the keyboard or the mouse was last touched', () => {
  const START = Date.parse('2026-12-31T09:00:00.000Z')
  interface Program extends EventEmitter { stdout: EventEmitter; kill: ReturnType<typeof vi.fn> }
  let programs: Array<Program & { file: string; args: readonly string[] }>, touched: number[], lost: number, logs: string[], stop: () => void
  const run = (file: string, args: readonly string[]): Program => {
    const it = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill: vi.fn(() => true), file, args })
    programs.push(it)
    return it
  }
  const watch = (platform: NodeJS.Platform, file?: string): void => { stop = watchDesk({ touched: (at) => touched.push(at), untold: () => { lost++ }, log: (line) => logs.push(line) }, { platform, run: run as never, file }) }
  const says = (text: string): void => { programs.at(-1)!.stdout.emit('data', Buffer.from(text)) }
  beforeEach(() => {
    vi.useFakeTimers({ now: START })
    programs = []; touched = []; lost = 0; logs = []
  })
  afterEach(() => { stop(); vi.useRealTimers() })

  it('on a Mac: as one osascript that stays says it, in seconds since', () => {
    watch('darwin')
    expect(programs.map(({ file, args }) => [file, ...args.slice(0, 2)])).toEqual([['/usr/bin/osascript', '-l', 'JavaScript']])
    says('342.0\n0.')
    vi.setSystemTime(START + 20_000)
    says('5\n')
    expect(touched).toEqual([START - 342_000, START + 19_500])
    stop()
    expect(programs[0]!.kill).toHaveBeenCalled()
    says('0.1\n')
    programs[0]!.emit('exit')
    expect([touched.length, lost, logs]).toEqual([2, 0, []])
  })

  it('is no longer told once that has ended, which is said once, and begun again ten minutes later', () => {
    watch('darwin')
    programs[0]!.emit('error')
    programs[0]!.emit('exit')
    expect([lost, logs.length]).toEqual([1, 1])
    vi.advanceTimersByTime(10 * 60_000)
    expect(programs).toHaveLength(2)
    says('3.0\n')
    expect(touched).toEqual([Date.now() - 3_000])
    programs[1]!.emit('exit')
    expect([lost, logs.length]).toEqual([2, 1])
  })

  it('is not known on another system: nothing is run', () => {
    watch('linux')
    vi.advanceTimersByTime(60 * 60_000)
    expect([programs, touched, lost]).toEqual([[], [], 0])
  })

  it('end to end, as the story touches its file, and never the real ones', async () => {
    vi.useRealTimers()
    const dir = mkdtempSync(join(tmpdir(), 'chief-desk-')), file = join(dir, 'desk')
    try {
      watch('darwin', file)
      writeFileSync(file, '')
      utimesSync(file, 1_000, 1_000)
      await vi.waitFor(() => expect(touched).toEqual([1_000_000]), 3_000)
      utimesSync(file, 2_000, 2_000)
      await vi.waitFor(() => expect(touched).toEqual([1_000_000, 2_000_000]), 3_000)
      expect(programs).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
