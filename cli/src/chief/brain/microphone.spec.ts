import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isMicHeld } from './microphone.js'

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

  it('is not known on another system until it is measured there: nothing is run', async () => {
    for (const platform of ['linux', 'win32'] as const) {
      const none = ran('{"dev":89,"running":1}')
      await expect(isMicHeld({ platform, run: none.run })).rejects.toThrow()
      expect(none.calls).toEqual([])
    }
  })
})
