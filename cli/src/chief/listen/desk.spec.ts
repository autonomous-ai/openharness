import { EventEmitter } from 'node:events'
import { mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Hands } from '../brain/moment.js'
import { DEV_TOUCH, watchDesk } from './desk.js'

describe('when the keyboard or the mouse was last touched', () => {
  const START = Date.parse('2026-12-31T09:00:00.000Z')
  interface Program extends EventEmitter { stdout: EventEmitter; kill: ReturnType<typeof vi.fn> }
  let programs: Array<Program & { file: string; args: readonly string[] }>, touched: number[], did: Hands[], lost: number, logs: string[], stop: () => void
  const run = (file: string, args: readonly string[]): Program => {
    const it = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill: vi.fn(() => true), file, args })
    programs.push(it)
    return it
  }
  const watch = (platform: NodeJS.Platform, file?: string): void => { stop = watchDesk({ touched: (at) => touched.push(at), hands: (one) => did.push(one), untold: () => { lost++ }, log: (line) => logs.push(line) }, { platform, run: run as never, file }) }
  const says = (text: string): void => { programs.at(-1)!.stdout.emit('data', Buffer.from(text)) }
  beforeEach(() => {
    vi.useFakeTimers({ now: START })
    programs = []; touched = []; did = []; lost = 0; logs = []
  })
  afterEach(() => { stop(); vi.useRealTimers() })

  it('on a Mac: as one osascript that stays says it, in seconds since', () => {
    watch('darwin')
    expect(programs.map(({ file, args }) => [file, ...args.slice(0, 2)])).toEqual([['/usr/bin/osascript', '-l', 'JavaScript']])
    says('342.0 360.0 0 0\n0.')
    vi.setSystemTime(START + 20_000)
    says('5 2.0 4 1\n')
    expect(touched).toEqual([START - 342_000, START + 19_500])
    expect(did).toEqual([{ touched: START - 342_000, worked: START - 360_000, keys: 0, mouse: 0 }, { touched: START + 19_500, worked: START + 18_000, keys: 4, mouse: 1 }])
    // What is no whole line of it is nothing.
    says('0.1\n0.1 0.1 3\nno 0.1 1 1\n')
    expect([touched.length, did.length]).toEqual([2, 2])
    stop()
    expect(programs[0]!.kill).toHaveBeenCalled()
    says('0.1 0.1 1 0\n')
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
    says('3.0 3.0 0 0\n')
    expect(touched).toEqual([Date.now() - 3_000])
    programs[1]!.emit('exit')
    expect([lost, logs.length]).toEqual([2, 1])
  })

  it('a build made here also takes a file touched in its folder for one touch, at that moment, and a released one never looks at it', async () => {
    vi.useRealTimers()
    const dir = mkdtempSync(join(tmpdir(), 'chief-desk-'))
    try {
      const door = join(dir, DEV_TOUCH), at = (version: string, platform: NodeJS.Platform = 'darwin'): void => { stop = watchDesk({ touched: (one) => touched.push(one), hands: (one) => did.push(one), untold: () => { lost++ }, log: () => {} }, { platform, run: run as never, folder: dir, version }) }
      const goes = async (when: number): Promise<void> => { const made = join(dir, 'made'); writeFileSync(made, ''); utimesSync(made, when, when); renameSync(made, door); await new Promise((done) => setTimeout(done, 1_200)) }
      for (const version of ['0.9.12', '1.0.0']) { at(version); await goes(1_000); await goes(2_000); stop() }
      at('0.9.12-dev.7c0587b6ef', 'linux'); await goes(2_500); stop()
      expect(touched).toEqual([])
      // How it stands at first is no touch.
      at('0.9.12-dev.7c0587b6ef.dirty'); await goes(2_500); await goes(3_000); await goes(3_000); await goes(4_000)
      expect(touched).toEqual([3_000_000, 4_000_000])
      // It is a mouse that was moved: they came back, and are at nothing.
      expect(did.at(-1)).toEqual({ touched: 4_000_000, worked: 0, keys: 0, mouse: 0 })
      // The real ones are watched beside it.
      says('0.5 0.5 0 1\n'); expect(Date.now() - touched.at(-1)!).toBeLessThan(5_000)
      stop(); await goes(5_000); expect(touched).not.toContain(5_000_000)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }, 20_000)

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
      // Made elsewhere and put there with its time: made there, it could be seen a moment before it had it.
      const made = join(dir, 'made')
      writeFileSync(made, ''); utimesSync(made, 1_000, 1_000); renameSync(made, file)
      await vi.waitFor(() => expect(touched).toEqual([1_000_000]), 3_000)
      const next = join(dir, 'next')
      writeFileSync(next, '5 1')
      utimesSync(next, 2_000, 2_000)
      renameSync(next, file)
      await vi.waitFor(() => expect(touched).toEqual([1_000_000, 2_000_000]), 3_000)
      expect(did).toEqual([{ touched: 1_000_000, worked: 0, keys: 0, mouse: 0 }, { touched: 2_000_000, worked: 2_000_000, keys: 5, mouse: 1 }])
      expect(programs).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
