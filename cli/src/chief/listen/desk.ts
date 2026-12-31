/**
 * When somebody last touched this computer's keyboard or mouse, for Chief to speak up only to somebody at the desk that the Pro stands on (presence.ts). What was typed,
 * and where, is never looked at.
 *
 * On a Mac, the system's own count of the seconds since the last key, click or move of a device in a hand (CoreGraphics), read by one osascript that stays: no permission is asked. It
 * looks once a second and says so as one is touched after ten seconds without, and every half a minute while they go on, so it is silent while nobody is there. 24 MB and 0.1 % of a core (measured 2026-12-31).
 * On Windows and Linux it is not known: there they are taken for near by what they write and do on a Pro, as before.
 * A build made here takes [DEV_TOUCH] in Chief's folder, touched, for one touch beside the real ones, so that it can be tried on a Pro with nobody at the computer, as its lock is none to Chief
 * (services/devices.ts). A released one never looks at it. To be taken out on 2027-01-04.
 * End to end, HARNESSD_TEST_DESK_FILE stands in for them: they are touched as the file is, with no file nobody can tell, and the real ones are never looked at.
 */
import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { harnessdEnv } from '../../lib/harnessdEnv.js'
import { isLocalDevBuild } from '../../lib/selfUpdate.js'
import { VERSION } from '../../version.js'
import type { Log } from '../types.js'

/** One that ended by itself is begun again after this. */
const AGAIN_MS = 10 * 60_000
export const DEV_TOUCH = 'dev-touch'
/** How often such a file, or a story's, is looked at. */
const FILE_MS = 500

/** The seconds since the last touch, a line of its own at first and at each touch worth telling. It ends by itself once Chief is gone, which had no time to stop it: its
 *  parent is launchd then. */
const WATCH = `ObjC.import('CoreGraphics')
ObjC.bindFunction('CGEventSourceSecondsSinceLastEventType', ['double', ['int', 'unsigned int']])
ObjC.bindFunction('getppid', ['int', []])
const HARDWARE = 1, ANY = 0xffffffff, out = $.NSFileHandle.fileHandleWithStandardOutput
let was = 0, told
while ($.getppid() !== 1) {
  const idle = $.CGEventSourceSecondsSinceLastEventType(HARDWARE, ANY), now = Date.now() / 1000
  if (told === undefined || (idle < 2 && (was >= 10 || now - told >= 30))) { told = now; out.writeData($(idle.toFixed(1) + '\\n').dataUsingEncoding($.NSUTF8StringEncoding)) }
  was = idle
  delay(1)
}`

/** What this needs of a child process. */
interface Child { stdout: { on(event: 'data', then: (bytes: Buffer) => void): unknown }; on(event: 'error' | 'exit', then: () => void): unknown; kill(): boolean }
const stays = (file: string, args: readonly string[]): Child => spawn(file, args, { stdio: ['ignore', 'pipe', 'ignore'] })

/** Tells [touched] when the keyboard or the mouse was last touched, now and as somebody goes on, until it is stopped, and [untold] where nobody can tell any more. */
export function watchDesk({ touched, untold, log }: { touched: (at: number) => void; untold: () => void; log: Log }, { platform = process.platform, run = stays, file = harnessdEnv().HARNESSD_TEST_DESK_FILE, now = Date.now, folder, version = VERSION }: { platform?: NodeJS.Platform; run?: typeof stays; file?: string; now?: () => number; /** Chief's. */ folder?: string; version?: string } = {}): () => void {
  let isOver = false, isSaid = false, child: Child | undefined, timer: NodeJS.Timeout | undefined, devTimer: NodeJS.Timeout | undefined
  const begin = (): void => {
    let half = ''
    const its = child = run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', WATCH])
    its.stdout.on('data', (bytes) => {
      const lines = (half + String(bytes)).split('\n')
      half = lines.pop()!
      for (const line of lines) if (!isOver && /^\d+(?:\.\d+)?$/.test(line)) touched(now() - Number(line) * 1_000)
    })
    const ended = (): void => {
      if (isOver || child !== its) return
      child = undefined
      untold()
      if (!isSaid) log('[chief] listen: the keyboard and the mouse are not watched, so what they write to an agent counts as being there')
      isSaid = true
      timer = setTimeout(begin, AGAIN_MS)
    }
    its.on('error', ended)
    its.on('exit', ended)
  }
  let last = 0
  const looks = (): void => { stat(file!).then(({ mtimeMs }) => { if (!isOver && mtimeMs !== last) touched(last = mtimeMs) }, () => {}) }

  if (file) { looks(); timer = setInterval(looks, FILE_MS) }
  else if (platform === 'darwin') {
    begin()
    if (folder !== undefined && isLocalDevBuild(version)) {
      const door = join(folder, DEV_TOUCH)
      let was: number | undefined
      // How it stands at first is no touch.
      const opens = (): void => { stat(door).then(({ mtimeMs }) => mtimeMs, () => 0).then((at) => { if (!isOver && was !== undefined && at !== 0 && at !== was) touched(at); was = at }) }
      opens(); devTimer = setInterval(opens, FILE_MS)
    }
  }
  return () => {
    isOver = true
    clearTimeout(timer)
    clearInterval(devTimer)
    child?.kill()
  }
}
