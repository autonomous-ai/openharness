/**
 * When somebody last touched this computer's keyboard or mouse, for Chief to speak up only to somebody at the desk that the Pro stands on (presence.ts), and how busy they are with them, for
 * it to wait until they pause (brain/moment.ts). What was typed, and where, is never looked at.
 *
 * On a Mac, the system's own count of the seconds since the last key, click or move of a device in a hand (CoreGraphics), read by one osascript that stays: no permission is asked. It
 * looks once a second and says so as work begins after three seconds without, every five seconds while it goes on, at a touch after ten seconds without, and every half a minute while the mouse
 * is only moved, so it is silent while nobody is there. 24 MB, and 0.14 % of a core while somebody works (measured 2026-12-31).
 * On Windows and Linux it is not known: there they are taken for near by what they write and do on a Pro, as before.
 * A build made here takes [DEV_TOUCH] in Chief's folder, touched, for one touch beside the real ones, so that it can be tried on a Pro with nobody at the computer, as its lock is none to Chief
 * (services/devices.ts). A released one never looks at it. To be taken out on 2027-01-04.
 * End to end, HARNESSD_TEST_DESK_FILE stands in for them: they are touched as the file is, with no file nobody can tell, and the real ones are never looked at. In it `<keys> <mouse>`, as in Hands;
 * empty, the mouse was only moved.
 */
import { spawn } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { harnessdEnv } from '../../lib/harnessdEnv.js'
import { isLocalDevBuild } from '../../lib/selfUpdate.js'
import { VERSION } from '../../version.js'
import type { Hands } from '../brain/moment.js'
import type { Log } from '../types.js'

/** One that ended by itself is begun again after this. */
const AGAIN_MS = 10 * 60_000
export const DEV_TOUCH = 'dev-touch'
/** How often such a file, or a story's, is looked at. */
const FILE_MS = 500

/** A line at first and at each change worth telling: the seconds since any touch, since the last key, click, scroll or drag, and in how many seconds since the last line there were keys, and
 *  clicks, scrolls or drags. It ends by itself once Chief is gone, which had no time to stop it: its parent is launchd then. */
const WATCH = `ObjC.import('CoreGraphics')
ObjC.bindFunction('CGEventSourceSecondsSinceLastEventType', ['double', ['int', 'unsigned int']])
ObjC.bindFunction('getppid', ['int', []])
const HARDWARE = 1, ANY = [0xffffffff], KEYS = [10], MOUSE = [1, 3, 25, 6, 7, 27, 22], out = $.NSFileHandle.fileHandleWithStandardOutput
const since = (kinds) => Math.min(...kinds.map((kind) => $.CGEventSourceSecondsSinceLastEventType(HARDWARE, kind)))
let was = 0, wasWork = 0, told, looked = Date.now() / 1000, keys = 0, mouse = 0
while ($.getppid() !== 1) {
  const now = Date.now() / 1000, past = now - looked, idle = since(ANY), key = since(KEYS), hand = since(MOUSE), work = Math.min(key, hand)
  if (told !== undefined) { keys += key < past ? 1 : 0; mouse += hand < past ? 1 : 0 }
  if (told === undefined || (idle < 2 && was >= 10) || (work < past && wasWork >= 3) || (keys + mouse && now - told >= 5) || (idle < 2 && now - told >= 30)) {
    told = now
    out.writeData($([idle.toFixed(1), work.toFixed(1), keys, mouse].join(' ') + '\\n').dataUsingEncoding($.NSUTF8StringEncoding))
    keys = mouse = 0
  }
  was = idle
  wasWork = work
  looked = now
  delay(1)
}`
const LINE = /^(\d+(?:\.\d+)?) (\d+(?:\.\d+)?) (\d+) (\d+)$/

/** What this needs of a child process. */
interface Child { stdout: { on(event: 'data', then: (bytes: Buffer) => void): unknown }; on(event: 'error' | 'exit', then: () => void): unknown; kill(): boolean }
const stays = (file: string, args: readonly string[]): Child => spawn(file, args, { stdio: ['ignore', 'pipe', 'ignore'] })

const moves = (at: number, keys = 0, mouse = 0): Hands => ({ touched: at, worked: keys + mouse ? at : 0, keys, mouse })

/** Tells [touched] when the keyboard or the mouse was last touched, now and as somebody goes on, and [hands] what they do there, until it is stopped, and [untold] where nobody can tell any more. */
export function watchDesk({ touched, hands, untold, log }: { touched: (at: number) => void; hands: (one: Hands) => void; untold: () => void; log: Log }, { platform = process.platform, run = stays, file = harnessdEnv().HARNESSD_TEST_DESK_FILE, now = Date.now, folder, version = VERSION }: { platform?: NodeJS.Platform; run?: typeof stays; file?: string; now?: () => number; /** Chief's. */ folder?: string; version?: string } = {}): () => void {
  let isOver = false, isSaid = false, child: Child | undefined, timer: NodeJS.Timeout | undefined, devTimer: NodeJS.Timeout | undefined
  const tell = (one: Hands): void => { touched(one.touched); hands(one) }
  const begin = (): void => {
    let half = ''
    const its = child = run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', WATCH])
    its.stdout.on('data', (bytes) => {
      const lines = (half + String(bytes)).split('\n')
      half = lines.pop()!
      for (const line of lines) {
        const [, idle, work, keys, mouse] = LINE.exec(line) ?? []
        if (!isOver && idle !== undefined) tell({ touched: now() - Number(idle) * 1_000, worked: now() - Number(work) * 1_000, keys: Number(keys), mouse: Number(mouse) })
      }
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
  const looks = async (): Promise<void> => {
    const { mtimeMs } = await stat(file!)
    if (isOver || mtimeMs === last) return
    last = mtimeMs
    const [keys = 0, mouse = 0] = (await readFile(file!, 'utf8')).split(' ').filter(Boolean).map(Number)
    if (!isOver) tell(moves(mtimeMs, keys, mouse))
  }
  const look = (): void => { looks().catch(() => {}) }

  if (file) { look(); timer = setInterval(look, FILE_MS) }
  else if (platform === 'darwin') {
    begin()
    if (folder !== undefined && isLocalDevBuild(version)) {
      const door = join(folder, DEV_TOUCH)
      let was: number | undefined
      // How it stands at first is no touch.
      const opens = (): void => { stat(door).then(({ mtimeMs }) => mtimeMs, () => 0).then((at) => { if (!isOver && was !== undefined && at !== 0 && at !== was) tell(moves(at)); was = at }) }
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
