import { errorKind } from '../lib/log.js'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

type Run = (file: string, args: string[], options: { timeout: number; shell: false; env: NodeJS.ProcessEnv }) => Promise<unknown>

// One throttle for the whole Mac, including a dial that just reconnected.
// This only asks macOS to light the display. The session stays locked.
export function createDisplayWake(
  ownsConsole: () => boolean,
  log: (line: string) => void,
  { platform = process.platform, run = promisify(execFile) }: { platform?: NodeJS.Platform; run?: Run } = {},
) {
  let last = -Infinity
  return async () => {
    const now = performance.now()
    if (platform !== 'darwin' || now - last < 5000 || !ownsConsole()) return
    last = now
    try {
      await run('/usr/bin/caffeinate', ['-u', '-t', '1'], { shell: false, timeout: 2000, env: {} })
    } catch (error) {
      log('cable: display wake failed' + ' · ' + errorKind(error))
    }
  }
}
