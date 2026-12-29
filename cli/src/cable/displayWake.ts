import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { errorKind } from '../lib/log.js'
import { isUsbConsoleUser } from './usbConsoleUser.js'

/** One in this long for the whole computer, whichever Pro asks: a hand touches a dark glass more than once. */
export const WAKE_EVERY_MS = 5_000

/**
 * Lights this Mac's display for a touch on a Pro whose computer is locked (devices/harness-pro/docs/chief.md,
 * `wakeDisplay`), so the person can unlock it: `caffeinate -u` says someone is there, for a second. The session stays
 * locked. Only for the account at the screen, and on macOS alone, where the lock turns the glass off.
 */
export function createDisplayWake(log: (line: string) => void, { platform = process.platform, here = () => isUsbConsoleUser(), run = promisify(execFile) }: {
  platform?: NodeJS.Platform
  here?: () => boolean
  run?: (file: string, args: string[], options: { timeout: number }) => Promise<unknown>
} = {}): () => Promise<void> {
  let last = -Infinity
  return async () => {
    const now = performance.now()
    if (platform !== 'darwin' || now - last < WAKE_EVERY_MS || !here()) return
    last = now
    try {
      await run('/usr/bin/caffeinate', ['-u', '-t', '1'], { timeout: 3_000 })
    } catch (error) {
      log(`[device] display wake failed · ${errorKind(error)}`)
    }
  }
}
